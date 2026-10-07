-- Submissions, partitioned by month of KoBo submission time (SRS 5.2, R-KB-3, R-KB-4, R-KB-5, R-NF-8).
-- Owner: backend-ingestion.
--
-- Idempotency: a global unique constraint cannot exist on a partitioned table unless it contains the partition key,
-- so the KoBo UUID is made unique in submission_keys (inserted first, ON CONFLICT DO NOTHING). submission_keys.id is the
-- stable submission identifier: other tables (datasets) may reference it with a foreign key.

CREATE TABLE submission_keys (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kobo_uuid     uuid NOT NULL,
  submitted_at  timestamptz NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX submission_keys_kobo_uq ON submission_keys (kobo_uuid);

CREATE TABLE submissions (
  id                    uuid NOT NULL,                    -- = submission_keys.id
  kobo_uuid             uuid NOT NULL,                    -- _uuid of the KoBo submission
  kobo_id               bigint,                           -- _id
  root_uuid             uuid,                             -- meta/rootUuid (edited submissions keep the original)
  country_id            uuid NOT NULL REFERENCES countries (id),
  project_id            uuid REFERENCES projects (id),    -- copy of forms.project_id, refreshed when the mapping changes
  form_id               uuid NOT NULL REFERENCES forms (id),
  form_version_id       uuid REFERENCES form_versions (id),
  kobo_version          text,                             -- __version__ exactly as received
  version_exact         boolean NOT NULL DEFAULT true,    -- false when the definition of that version could not be fetched
  submitted_at          timestamptz NOT NULL,             -- _submission_time (partition key)
  collected_by          text,
  received_via          text NOT NULL,
  payload               jsonb NOT NULL,                   -- raw KoBo payload, stored unmodified (R-KB-5)
  payload_sha256        text NOT NULL,
  attachments           jsonb NOT NULL DEFAULT '[]'::jsonb,   -- references only (R-KB-7)
  normalisation_status  text NOT NULL DEFAULT 'ok',
  normalisation_error   text,
  normalisation_version integer NOT NULL DEFAULT 1,
  quality_flags         text[] NOT NULL DEFAULT '{}',
  -- time (5.1)
  event_at              timestamptz,
  event_date            date,
  -- place (5.1, R-GEO-3)
  location_status       text NOT NULL DEFAULT 'missing',
  location_key          text,                             -- normalised label used to find the quarantine entry
  location_label        text,
  unit_id               uuid REFERENCES admin_units (id),
  unit_level            text,
  site_id               uuid REFERENCES sites (id),
  latitude              double precision,
  longitude             double precision,
  -- subject (5.1), aggregate form only
  subject_kind          text,
  subject_count         integer,
  subject               jsonb,
  ingested_at           timestamptz NOT NULL DEFAULT now(),
  normalised_at         timestamptz,
  PRIMARY KEY (id, submitted_at),
  CONSTRAINT submissions_via_chk CHECK (received_via IN ('webhook', 'catchup', 'manual')),
  CONSTRAINT submissions_norm_chk CHECK (normalisation_status IN ('ok', 'error')),
  CONSTRAINT submissions_location_chk CHECK (location_status IN ('resolved', 'quarantined', 'missing'))
) PARTITION BY RANGE (submitted_at);

CREATE INDEX submissions_kobo_idx ON submissions (kobo_uuid);
CREATE INDEX submissions_form_event_idx ON submissions (form_id, event_date);
CREATE INDEX submissions_project_event_idx ON submissions (project_id, event_date);
CREATE INDEX submissions_unit_idx ON submissions (unit_id, event_date);
CREATE INDEX submissions_site_idx ON submissions (site_id) WHERE site_id IS NOT NULL;
CREATE INDEX submissions_quarantine_idx ON submissions (country_id, location_key) WHERE location_status = 'quarantined';
CREATE INDEX submissions_norm_error_idx ON submissions (form_id) WHERE normalisation_status = 'error';

CREATE TABLE submissions_default PARTITION OF submissions DEFAULT;

-- Creates the monthly partition (UTC months) if it does not exist. Called by the worker ahead of time.
CREATE FUNCTION mdp_ensure_submission_partition(p_month date) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  start_d date := date_trunc('month', p_month)::date;
  end_d   date := (date_trunc('month', p_month) + interval '1 month')::date;
  part    text := 'submissions_' || to_char(start_d, 'YYYY_MM');
BEGIN
  IF to_regclass(part) IS NULL THEN
    EXECUTE format('CREATE TABLE %I PARTITION OF submissions FOR VALUES FROM (%L) TO (%L)',
                   part, start_d::text || ' 00:00:00+00', end_d::text || ' 00:00:00+00');
  END IF;
  RETURN part;
END $$;

DO $do$
DECLARE m date := date '2025-01-01';
BEGIN
  WHILE m <= (date_trunc('month', now()) + interval '13 months')::date LOOP
    PERFORM mdp_ensure_submission_partition(m);
    m := (m + interval '1 month')::date;
  END LOOP;
END
$do$;
