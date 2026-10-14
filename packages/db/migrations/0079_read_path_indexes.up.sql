-- Read-path fit of submissions and aggregate table maintenance (docs/api/analytics-performance.md, "Indexes").
-- Owner: data-core (submissions read path), analytics (indicator_aggregates storage parameters).
--
-- 1. observed_on: the day a submission counts for (event date, else submission time in the reference zone). Until now
--    every reader recomputed COALESCE(event_date, (submitted_at AT TIME ZONE ...)::date), which no index can serve.
--    The stored generated column has exactly the expression of the analytics_observations view (0045 / 0070), so the
--    values do not change; the view and analytics_dirty_days now read the column, and predicates on observed_on reach
--    the (project_id, observed_on) index of every partition. Partitions are still chosen by submitted_at (partition
--    key): observed_on cannot prune them because an event date may precede the submission by any delay.
--    Generated columns on a partitioned table are defined on the parent and inherited by every partition (PG >= 12).
--    Changing the reference time zone requires a new migration (as it already did for the view).
--    Cost: adding a stored column rewrites every partition of submissions under an ACCESS EXCLUSIVE lock (seconds at
--    100,000 rows; plan a quiet window above one million, docs/runbooks/deploiement.md).
-- 2. (project_id, ingested_at) and (project_id, normalised_at): change detection of the incremental refresh
--    (analytics_dirty_days) without scanning the whole project.
-- 3. indicator_aggregates: the nightly reconcile rewrites every row and the incremental refresh deletes and rewrites
--    days every minute; the default autovacuum thresholds (20 % of the table) let dead rows pile up between runs.

ALTER TABLE submissions
  ADD COLUMN observed_on date
  GENERATED ALWAYS AS (COALESCE(event_date, (submitted_at AT TIME ZONE 'Indian/Antananarivo')::date)) STORED;

CREATE INDEX submissions_project_observed_idx ON submissions (project_id, observed_on);
CREATE INDEX submissions_project_ingested_idx ON submissions (project_id, ingested_at);
CREATE INDEX submissions_project_normalised_idx ON submissions (project_id, normalised_at) WHERE normalised_at IS NOT NULL;

-- Same columns, same order and same values as the last definition (0075, quality metrics in `data`): only the
-- expression of observed_on is replaced by the column.
CREATE OR REPLACE VIEW analytics_observations AS
  SELECT s.id,
         s.country_id,
         s.project_id,
         f.asset_uid AS form_key,
         COALESCE(s.event_at, s.submitted_at) AS observed_at,
         s.observed_on,
         CASE u.level WHEN 'region' THEN u.id WHEN 'district' THEN u.parent_id WHEN 'commune' THEN g.id END AS region_id,
         CASE u.level WHEN 'district' THEN u.id WHEN 'commune' THEN p.id END AS district_id,
         CASE u.level WHEN 'commune' THEN u.id END AS commune_id,
         s.site_id,
         COALESCE(d.state, 'ingested') AS state,
         ds.dataset_id,
         s.payload || jsonb_build_object(
           '_subject_count', s.subject_count,
           '_delay_hours', s.delay_hours,
           '_completeness', s.completeness,
           '_complete', CASE WHEN s.completeness IS NULL THEN NULL WHEN s.completeness >= 1 THEN 'yes' ELSE 'no' END,
           '_duplicate', CASE WHEN s.duplicate_of IS NULL THEN 'no' ELSE 'yes' END,
           '_flags', to_jsonb(s.quality_flags)) AS data,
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

ALTER TABLE indicator_aggregates SET (
  autovacuum_vacuum_scale_factor = 0.05,
  autovacuum_vacuum_threshold = 1000,
  autovacuum_vacuum_insert_scale_factor = 0.05,
  autovacuum_analyze_scale_factor = 0.02,
  autovacuum_analyze_threshold = 1000
);
