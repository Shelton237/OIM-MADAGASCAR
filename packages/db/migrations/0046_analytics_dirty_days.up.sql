-- Cheap change detection for the incremental refresh on the production tables (BE-21).
-- analytics_observations.updated_at is GREATEST(record time, lot state time): a filter on that expression scans every
-- submission of the project each minute. This function finds the (day, form) pairs that changed since a timestamp by
-- looking at recently ingested / normalised submissions, and at the submissions of the lots whose state changed
-- (semi-join, so that no per-row probe of the 70+ monthly partitions of submissions happens), so that an idle refresh stays cheap.
-- Contract: same day expression as the view analytics_observations; a record that became unusable is still reported
-- (its day must be recomputed so that it disappears from the aggregates).

CREATE FUNCTION analytics_dirty_days(p_project uuid, p_since timestamptz)
RETURNS TABLE (day date, form_key text)
LANGUAGE sql STABLE
-- Hash joins: probing the 70+ monthly partitions of submissions row by row (nested loop) costs seconds when a big lot changes.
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
