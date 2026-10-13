-- Reverts 0070: the analytics bindings go back to their 0045 / 0046 definitions before the columns they read are dropped.

CREATE OR REPLACE FUNCTION analytics_dirty_days(p_project uuid, p_since timestamptz)
RETURNS TABLE (day date, form_key text)
LANGUAGE sql STABLE
SET enable_nestloop = off
AS $$
  SELECT DISTINCT x.day, x.form_key FROM (
    SELECT COALESCE(s.event_date, (s.submitted_at AT TIME ZONE 'Indian/Antananarivo')::date) AS day, f.asset_uid AS form_key
    FROM submissions s JOIN forms f ON f.id = s.form_id
    WHERE s.project_id = p_project AND (s.ingested_at >= p_since OR s.normalised_at >= p_since)
    UNION ALL
    SELECT COALESCE(s.event_date, (s.submitted_at AT TIME ZONE 'Indian/Antananarivo')::date), f.asset_uid
    FROM submissions s JOIN forms f ON f.id = s.form_id
    WHERE s.project_id = p_project
      AND EXISTS (SELECT 1 FROM datasets d0 WHERE d0.project_id = p_project AND d0.state_changed_at >= p_since)  -- one-time filter: nothing scanned when no lot changed
      AND s.id IN (SELECT ds.submission_id FROM dataset_submissions ds JOIN datasets d ON d.id = ds.dataset_id
                   WHERE d.project_id = p_project AND d.state_changed_at >= p_since)
  ) x
$$;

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
         GREATEST(COALESCE(s.normalised_at, s.ingested_at), s.ingested_at, d.state_changed_at) AS updated_at
  FROM submissions s
  JOIN forms f ON f.id = s.form_id
  LEFT JOIN sites st ON st.id = s.site_id
  LEFT JOIN admin_units u ON u.id = COALESCE(s.unit_id, st.unit_id)
  LEFT JOIN admin_units p ON p.id = u.parent_id
  LEFT JOIN admin_units g ON g.id = p.parent_id
  LEFT JOIN dataset_submissions ds ON ds.submission_id = s.id
  LEFT JOIN datasets d ON d.id = ds.dataset_id
  WHERE s.project_id IS NOT NULL AND s.normalisation_status = 'ok';

UPDATE location_quarantine SET reason = 'no_match' WHERE reason = 'unknown_site';
ALTER TABLE location_quarantine DROP CONSTRAINT location_quarantine_reason_chk;
ALTER TABLE location_quarantine ADD CONSTRAINT location_quarantine_reason_chk CHECK (reason IN ('no_match', 'ambiguous', 'outside_boundaries'));

ALTER TABLE kobo_connectors DROP CONSTRAINT IF EXISTS kobo_connectors_reconcile_chk;
ALTER TABLE kobo_connectors DROP COLUMN IF EXISTS reconcile_interval_min;

ALTER TABLE forms
  DROP COLUMN IF EXISTS catch_up_backfill_cursor,
  DROP COLUMN IF EXISTS catch_up_failed_at,
  DROP COLUMN IF EXISTS last_reconciled_at;

DROP INDEX IF EXISTS submission_keys_kobo_id_idx;
DROP INDEX IF EXISTS submission_keys_root_idx;
ALTER TABLE submission_keys
  DROP COLUMN IF EXISTS form_id,
  DROP COLUMN IF EXISTS root_uuid,
  DROP COLUMN IF EXISTS kobo_id;

DROP INDEX IF EXISTS submissions_lifecycle_idx;
ALTER TABLE submissions
  DROP COLUMN IF EXISTS deprecated_uuid,
  DROP COLUMN IF EXISTS kobo_last_edited_at,
  DROP COLUMN IF EXISTS superseded_by,
  DROP COLUMN IF EXISTS superseded_at,
  DROP COLUMN IF EXISTS kobo_deleted_at,
  DROP COLUMN IF EXISTS validation_status,
  DROP COLUMN IF EXISTS lifecycle_changed_at;
