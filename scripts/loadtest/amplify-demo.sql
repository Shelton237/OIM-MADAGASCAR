-- Load test data: multiplies the synthetic submissions of the demonstration project (docs/ops/demo-data.md) on a
-- STAGING COPY, so that screens can be measured with about one million records (docs/runbooks/test-de-charge.md).
--
--   psql -v ON_ERROR_STOP=1 -v scale=27 -d mdp_loadtest -f scripts/loadtest/amplify-demo.sql
--
-- scale = target multiple of the demo (37,261 records x 27 = about 1,006,000). Each copy keeps the day, place, form, lot
-- and answers of its original (synthetic), with new identifiers and a "_loadtest_copy" marker in the payload; copies
-- are linked to the lot of their original, so the data states are those of the demo. Running it again first removes
-- the previous copies (idempotent). Afterwards the indicators of the project are flagged for a rebuild (the worker
-- does it within a minute), or run the nightly reconcile by hand.
--
-- Guards: refuses a database whose name does not contain "staging", "loadtest" or "test", and a project that is not
-- flagged as demonstration data (settings.demo = true). Never run `pnpm db:seed-demo` on the amplified copy: it sees a
-- different number of submissions and rewrites the demo, removing the copies.
\if :{?scale}
\else
  \echo 'Usage: psql -v scale=N -f amplify-demo.sql (N >= 1; 1 removes the copies)'
  \quit
\endif
\if :{?project_code}
\else
  \set project_code mpox-demo
\endif

SELECT set_config('mdp.loadtest_scale', :'scale', false), set_config('mdp.loadtest_project', :'project_code', false);

DO $guard$
BEGIN
  IF current_database() !~ '(staging|loadtest|test)' THEN
    RAISE EXCEPTION 'Refusing to amplify database "%": its name must contain staging, loadtest or test', current_database();
  END IF;
  IF current_setting('mdp.loadtest_scale') !~ '^[0-9]+$' OR current_setting('mdp.loadtest_scale')::int NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'scale must be an integer between 1 and 200';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM projects WHERE code = current_setting('mdp.loadtest_project') AND settings->>'demo' = 'true') THEN
    RAISE EXCEPTION 'No demonstration project with code % (settings.demo = true)', current_setting('mdp.loadtest_project');
  END IF;
END
$guard$;

BEGIN;

CREATE TEMP TABLE lt_project ON COMMIT DROP AS
  SELECT id FROM projects WHERE code = current_setting('mdp.loadtest_project') AND settings->>'demo' = 'true';

-- Previous copies.
CREATE TEMP TABLE lt_old ON COMMIT DROP AS
  SELECT s.id FROM submissions s WHERE s.project_id = (SELECT id FROM lt_project) AND s.payload ? '_loadtest_copy';
DELETE FROM dataset_submissions WHERE submission_id IN (SELECT id FROM lt_old);
DELETE FROM submissions WHERE id IN (SELECT id FROM lt_old) AND project_id = (SELECT id FROM lt_project);
DELETE FROM submission_keys WHERE id IN (SELECT id FROM lt_old);

CREATE TEMP TABLE lt_copy ON COMMIT DROP AS
  SELECT s.id AS original_id, k, gen_random_uuid() AS new_id, gen_random_uuid() AS new_uuid
  FROM submissions s
  CROSS JOIN generate_series(1, current_setting('mdp.loadtest_scale')::int - 1) AS k
  WHERE s.project_id = (SELECT id FROM lt_project) AND s.superseded_by IS NULL AND s.kobo_deleted_at IS NULL;

INSERT INTO submission_keys (id, kobo_uuid, submitted_at, form_id, root_uuid, kobo_id)
  SELECT c.new_id, c.new_uuid, s.submitted_at, s.form_id, c.new_uuid, NULL
  FROM lt_copy c JOIN submissions s ON s.id = c.original_id;

INSERT INTO submissions (id, kobo_uuid, kobo_id, root_uuid, country_id, project_id, form_id, form_version_id, kobo_version,
                         version_exact, submitted_at, collected_by, received_via, payload, payload_sha256, attachments,
                         normalisation_status, normalisation_error, normalisation_version, quality_flags, event_at, event_date,
                         location_status, location_key, location_label, unit_id, unit_level, site_id, latitude, longitude,
                         subject_kind, subject_count, subject, ingested_at, normalised_at, validation_status)
  SELECT c.new_id, c.new_uuid, NULL, c.new_uuid, s.country_id, s.project_id, s.form_id, s.form_version_id, s.kobo_version,
         s.version_exact, s.submitted_at, s.collected_by, 'manual', s.payload || jsonb_build_object('_loadtest_copy', c.k),
         s.payload_sha256, s.attachments, s.normalisation_status, s.normalisation_error, s.normalisation_version,
         s.quality_flags, s.event_at, s.event_date, s.location_status, s.location_key, s.location_label, s.unit_id,
         s.unit_level, s.site_id, s.latitude, s.longitude, s.subject_kind, s.subject_count, s.subject, now(), now(),
         s.validation_status
  FROM lt_copy c JOIN submissions s ON s.id = c.original_id;

INSERT INTO dataset_submissions (dataset_id, submission_id)
  SELECT ds.dataset_id, c.new_id FROM lt_copy c JOIN dataset_submissions ds ON ds.submission_id = c.original_id;

UPDATE indicators SET rebuild_pending = true WHERE project_id = (SELECT id FROM lt_project) AND status = 'active';

SELECT count(*) AS submissions_of_project FROM submissions WHERE project_id = (SELECT id FROM lt_project);
COMMIT;

ANALYZE submissions;
ANALYZE dataset_submissions;
