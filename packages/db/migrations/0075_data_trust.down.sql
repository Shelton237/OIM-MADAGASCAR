-- Reverts 0075: the analytics view goes back to its 0070 definition before the columns it reads are dropped.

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

DROP FUNCTION IF EXISTS dataset_composition(uuid);
DROP TABLE IF EXISTS dataset_snapshots;

ALTER TABLE datasets
  DROP COLUMN IF EXISTS frozen_at,
  DROP COLUMN IF EXISTS composition_sha256,
  DROP COLUMN IF EXISTS changed_after_validation_at;

DROP INDEX IF EXISTS submission_keys_duplicate_idx;
ALTER TABLE submission_keys DROP COLUMN IF EXISTS duplicate_key;

ALTER TABLE submissions
  DROP COLUMN IF EXISTS delay_hours,
  DROP COLUMN IF EXISTS completeness,
  DROP COLUMN IF EXISTS duplicate_of;
