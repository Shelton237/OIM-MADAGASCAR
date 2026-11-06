-- Reverts 0087: analytics_dirty_days goes back to its 0079 definition before the table it reads is dropped.
CREATE OR REPLACE FUNCTION analytics_dirty_days(p_project uuid, p_since timestamptz)
RETURNS TABLE (day date, form_key text)
LANGUAGE sql STABLE
SET enable_nestloop = off
AS $$
  SELECT DISTINCT x.day, x.form_key FROM (
    SELECT s.observed_on AS day, f.asset_uid AS form_key
    FROM submissions s JOIN forms f ON f.id = s.form_id
    WHERE s.project_id = p_project AND (s.ingested_at >= p_since OR s.normalised_at >= p_since OR s.lifecycle_changed_at >= p_since)
    UNION ALL
    SELECT s.observed_on, f.asset_uid
    FROM submissions s JOIN forms f ON f.id = s.form_id
    WHERE s.project_id = p_project
      AND EXISTS (SELECT 1 FROM datasets d0 WHERE d0.project_id = p_project AND d0.state_changed_at >= p_since)  -- one-time filter: nothing scanned when no lot changed
      AND s.id IN (SELECT ds.submission_id FROM dataset_submissions ds JOIN datasets d ON d.id = ds.dataset_id
                   WHERE d.project_id = p_project AND d.state_changed_at >= p_since)
  ) x
$$;

DROP TRIGGER IF EXISTS submissions_moved_day ON submissions;
DROP FUNCTION IF EXISTS analytics_record_moved_day();
DROP TABLE IF EXISTS analytics_moved_days;
