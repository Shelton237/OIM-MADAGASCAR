-- KoBo submission lifecycle (backend-ingestion): edits (supersession), deletions in KoBo (soft delete), KoBo validation
-- status, resumable catch-up, periodic reconciliation and unknown site codes in the quarantine.
-- The analytics bindings of 0045 / 0046 are re-declared so that superseded and deleted records are not counted.

-- ---- Submissions ------------------------------------------------------------------------------------------------
-- Nullable columns without default: on the partitioned table this is a catalogue-only change (no rewrite).
ALTER TABLE submissions
  ADD COLUMN deprecated_uuid      uuid,          -- meta/deprecatedID: the revision this one replaces (KoBo edit)
  ADD COLUMN kobo_last_edited_at  timestamptz,   -- _last_edited, when the KoBo server provides it
  ADD COLUMN superseded_by        uuid,          -- id of the newer revision of the same KoBo submission (edit)
  ADD COLUMN superseded_at        timestamptz,
  ADD COLUMN kobo_deleted_at      timestamptz,   -- no longer listed by KoBo: soft delete, the row is kept for audit
  ADD COLUMN validation_status    text,          -- _validation_status.uid, e.g. validation_status_approved
  ADD COLUMN lifecycle_changed_at timestamptz;   -- last change of superseded_by / kobo_deleted_at (incremental refresh)

-- Only the few rows that changed carry a value: the partial index keeps the dirty-day lookup cheap.
CREATE INDEX submissions_lifecycle_idx ON submissions (project_id, lifecycle_changed_at) WHERE lifecycle_changed_at IS NOT NULL;

-- ---- Submission keys --------------------------------------------------------------------------------------------
-- submission_keys is not partitioned: it is where the revisions of one KoBo submission are found without probing every
-- monthly partition of submissions. root_uuid = meta/rootUuid, or the submission's own uuid for an original.
ALTER TABLE submission_keys
  ADD COLUMN form_id   uuid,
  ADD COLUMN root_uuid uuid,
  ADD COLUMN kobo_id   bigint;

UPDATE submission_keys k
   SET form_id = s.form_id, root_uuid = COALESCE(s.root_uuid, s.kobo_uuid), kobo_id = s.kobo_id
  FROM submissions s
 WHERE s.id = k.id;

CREATE INDEX submission_keys_root_idx ON submission_keys (form_id, root_uuid);
CREATE INDEX submission_keys_kobo_id_idx ON submission_keys (form_id, kobo_id) WHERE kobo_id IS NOT NULL;

-- ---- Forms and connector ----------------------------------------------------------------------------------------
ALTER TABLE forms
  ADD COLUMN catch_up_backfill_cursor timestamptz,   -- set while a full pass is in progress: where to resume it
  ADD COLUMN catch_up_failed_at       timestamptz,   -- last KoBo-side failure of this form (per-form backoff)
  ADD COLUMN last_reconciled_at       timestamptz;

ALTER TABLE kobo_connectors
  ADD COLUMN reconcile_interval_min integer NOT NULL DEFAULT 1440,
  ADD CONSTRAINT kobo_connectors_reconcile_chk CHECK (reconcile_interval_min BETWEEN 60 AND 10080);

-- ---- Quarantine: unknown monitoring site codes ------------------------------------------------------------------
ALTER TABLE location_quarantine DROP CONSTRAINT location_quarantine_reason_chk;
ALTER TABLE location_quarantine ADD CONSTRAINT location_quarantine_reason_chk
  CHECK (reason IN ('no_match', 'ambiguous', 'outside_boundaries', 'unknown_site'));

-- ---- Analytics bindings (same columns as 0045 / same signature as 0046) ------------------------------------------
-- A superseded revision or a submission deleted in KoBo is not a usable record. lifecycle_changed_at moves updated_at
-- so that the incremental refresh recomputes the day.
CREATE OR REPLACE VIEW analytics_observations AS
  SELECT s.id,
         s.country_id,
         s.project_id,
         f.asset_uid AS form_key,
         COALESCE(s.event_at, s.submitted_at) AS observed_at,
         COALESCE(s.event_date, (s.submitted_at AT TIME ZONE 'Indian/Antananarivo')::date) AS observed_on,
         CASE u.level WHEN 'region' THEN u.id WHEN 'district' THEN u.parent_id WHEN 'commune' THEN g.id END AS region_id,
         CASE u.level WHEN 'district' THEN u.id WHEN 'commune' THEN p.id END AS district_id,
         CASE u.level WHEN 'commune' THEN u.id END AS commune_id,
         s.site_id,
         COALESCE(d.state, 'ingested') AS state,
         ds.dataset_id,
         s.payload || jsonb_build_object('_subject_count', s.subject_count) AS data,
         GREATEST(COALESCE(s.normalised_at, s.ingested_at), s.ingested_at, d.state_changed_at, s.lifecycle_changed_at) AS updated_at
  FROM submissions s
  JOIN forms f ON f.id = s.form_id
  LEFT JOIN sites st ON st.id = s.site_id
  LEFT JOIN admin_units u ON u.id = COALESCE(s.unit_id, st.unit_id)
  LEFT JOIN admin_units p ON p.id = u.parent_id
  LEFT JOIN admin_units g ON g.id = p.parent_id
  LEFT JOIN dataset_submissions ds ON ds.submission_id = s.id
  LEFT JOIN datasets d ON d.id = ds.dataset_id
  WHERE s.project_id IS NOT NULL AND s.normalisation_status = 'ok'
    AND s.superseded_by IS NULL AND s.kobo_deleted_at IS NULL;

-- A record that was superseded or deleted is still reported (its day must be recomputed so that it disappears).
CREATE OR REPLACE FUNCTION analytics_dirty_days(p_project uuid, p_since timestamptz)
RETURNS TABLE (day date, form_key text)
LANGUAGE sql STABLE
SET enable_nestloop = off
AS $$
  SELECT DISTINCT x.day, x.form_key FROM (
    SELECT COALESCE(s.event_date, (s.submitted_at AT TIME ZONE 'Indian/Antananarivo')::date) AS day, f.asset_uid AS form_key
    FROM submissions s JOIN forms f ON f.id = s.form_id
    WHERE s.project_id = p_project AND (s.ingested_at >= p_since OR s.normalised_at >= p_since OR s.lifecycle_changed_at >= p_since)
    UNION ALL
    SELECT COALESCE(s.event_date, (s.submitted_at AT TIME ZONE 'Indian/Antananarivo')::date), f.asset_uid
    FROM submissions s JOIN forms f ON f.id = s.form_id
    WHERE s.project_id = p_project
      AND EXISTS (SELECT 1 FROM datasets d0 WHERE d0.project_id = p_project AND d0.state_changed_at >= p_since)  -- one-time filter: nothing scanned when no lot changed
      AND s.id IN (SELECT ds.submission_id FROM dataset_submissions ds JOIN datasets d ON d.id = ds.dataset_id
                   WHERE d.project_id = p_project AND d.state_changed_at >= p_since)
  ) x
$$;
