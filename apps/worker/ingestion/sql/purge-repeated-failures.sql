-- Folds repeated identical connector failures of the ingestion journal into one row each (the latest), keeping the
-- number of repetitions in details.repeatCount and the first date in details.firstAt, then clears the failure counters
-- of the connector and of the forms so that the console starts from a clean state. Idempotent: running it again changes
-- nothing. Rows concerning a submission (kobo_uuid set), successes and alerts are never touched.
WITH g AS (
  SELECT country_id, form_id, source, error_code, error, max(id) AS keep_id,
         sum(COALESCE((details->>'repeatCount')::int, 1)) AS n, min(created_at) AS first_at
  FROM ingestion_logs
  WHERE result = 'failure' AND kobo_uuid IS NULL AND source IN ('catchup', 'connector', 'discovery', 'schema_sync')
  GROUP BY country_id, form_id, source, error_code, error
  HAVING count(*) > 1
), upd AS (
  UPDATE ingestion_logs l
  SET details = (CASE WHEN jsonb_typeof(l.details) = 'object' THEN l.details ELSE '{}'::jsonb END)
                || jsonb_build_object('repeatCount', g.n, 'firstAt', g.first_at)
  FROM g WHERE l.id = g.keep_id
  RETURNING l.id
)
DELETE FROM ingestion_logs l USING g
WHERE l.country_id = g.country_id AND l.form_id IS NOT DISTINCT FROM g.form_id AND l.source = g.source
  AND l.error_code IS NOT DISTINCT FROM g.error_code AND l.error IS NOT DISTINCT FROM g.error
  AND l.result = 'failure' AND l.kobo_uuid IS NULL AND l.id <> g.keep_id;

UPDATE kobo_connectors SET consecutive_failures = 0, alerted_at = NULL, last_error = NULL WHERE consecutive_failures <> 0 OR alerted_at IS NOT NULL OR last_error IS NOT NULL;
UPDATE forms SET consecutive_failures = 0, alerted_at = NULL, last_error = NULL WHERE consecutive_failures <> 0 OR alerted_at IS NOT NULL OR last_error IS NOT NULL;
