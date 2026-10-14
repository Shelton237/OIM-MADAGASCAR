-- Data trust (ADR-0019): frozen composition of validated and published batches, and per-submission quality metrics.
--
-- 1. A batch entering validated or published is frozen: the sorted ids of its usable submissions and their sha256 are
--    stored in dataset_snapshots. A later change of a usable submission of a frozen batch (KoBo edit, deletion,
--    restoration) sends the batch back to under_review (packages/db/src/snapshots.ts).
-- 2. Quality metrics computed at normalisation (delay, completeness, duplicate suspicion) are stored in columns and
--    exposed to analytics through analytics_observations.data (keys prefixed with "_").

-- ---- Submissions: quality metrics -------------------------------------------------------------------------------
-- Nullable columns without default: on the partitioned table this is a catalogue-only change (no rewrite).
ALTER TABLE submissions
  ADD COLUMN delay_hours  numeric(10,2),  -- submitted_at - event time, in hours; null when the event time is not known
  ADD COLUMN completeness numeric(5,4),   -- share of the required questions answered (0..1); null when none is required
  ADD COLUMN duplicate_of uuid;           -- earlier usable submission of the project with the same duplicate signature

-- The duplicate signature (sha256 of project, configured answers, event date and place) lives in the non-partitioned
-- key table, so that finding an earlier submission with the same signature is one index probe.
ALTER TABLE submission_keys ADD COLUMN duplicate_key text;
CREATE INDEX submission_keys_duplicate_idx ON submission_keys (duplicate_key, submitted_at) WHERE duplicate_key IS NOT NULL;

-- ---- Datasets: freezing ---------------------------------------------------------------------------------------
ALTER TABLE datasets
  ADD COLUMN frozen_at                   timestamptz,  -- set while validated / published: when the composition was frozen
  ADD COLUMN composition_sha256          text,         -- sha256 of the last snapshot
  ADD COLUMN changed_after_validation_at timestamptz;  -- a source change reopened the batch; cleared by the next snapshot

CREATE TABLE dataset_snapshots (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  dataset_id       uuid NOT NULL REFERENCES datasets (id) ON DELETE CASCADE,
  country_id       uuid NOT NULL REFERENCES countries (id),
  project_id       uuid NOT NULL REFERENCES projects (id),
  state            text NOT NULL,
  submission_count integer NOT NULL,
  submission_ids   uuid[] NOT NULL,  -- sorted (text order); one array per snapshot keeps a batch of thousands in one TOAST value
  sha256           text NOT NULL,    -- hex sha256 of the ids joined with "\n"
  trigger          text NOT NULL DEFAULT 'transition',
  created_by       uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dataset_snapshots_state_chk CHECK (state IN ('validated', 'published')),
  CONSTRAINT dataset_snapshots_trigger_chk CHECK (trigger IN ('transition', 'backfill', 'demo'))
);
CREATE INDEX dataset_snapshots_dataset_idx ON dataset_snapshots (dataset_id, created_at DESC);

-- Composition of a batch: its usable submissions (ADR-0010: superseded_by IS NULL AND kobo_deleted_at IS NULL). A link
-- whose submission row is unknown (manual link of an id never ingested) is kept: nothing says it is unusable.
-- The join goes through submission_keys so that each probe of the partitioned table carries submitted_at.
CREATE FUNCTION dataset_composition(p_dataset uuid)
RETURNS TABLE (submission_ids uuid[], submission_count integer, sha256 text)
LANGUAGE sql STABLE
AS $$
  WITH usable AS (
    SELECT ds.submission_id AS id
    FROM dataset_submissions ds
    LEFT JOIN submission_keys k ON k.id = ds.submission_id
    LEFT JOIN submissions s ON s.id = k.id AND s.submitted_at = k.submitted_at
    WHERE ds.dataset_id = p_dataset
      AND (s.id IS NULL OR (s.superseded_by IS NULL AND s.kobo_deleted_at IS NULL))
  )
  SELECT COALESCE(array_agg(id ORDER BY id::text COLLATE "C"), ARRAY[]::uuid[]),
         count(*)::int,
         encode(sha256(convert_to(COALESCE(string_agg(id::text, E'\n' ORDER BY id::text COLLATE "C"), ''), 'UTF8')), 'hex')
  FROM usable
$$;

-- Batches already validated or published are frozen as they are now (the composition at validation time is unknown).
INSERT INTO dataset_snapshots (dataset_id, country_id, project_id, state, submission_count, submission_ids, sha256, trigger)
SELECT d.id, d.country_id, d.project_id, d.state, c.submission_count, c.submission_ids, c.sha256, 'backfill'
FROM datasets d CROSS JOIN LATERAL dataset_composition(d.id) c
WHERE d.state IN ('validated', 'published');

UPDATE datasets d SET frozen_at = d.state_changed_at, composition_sha256 = s.sha256
FROM dataset_snapshots s
WHERE s.dataset_id = d.id AND s.trigger = 'backfill';

-- ---- Analytics binding (last definition: 0070) -----------------------------------------------------------------
-- Same columns and usable-row filter as 0070; `data` additionally carries the quality metrics so that indicators can
-- count them: _delay_hours, _completeness, _complete (yes/no, null when unknown), _duplicate (yes/no), _flags (array).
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
