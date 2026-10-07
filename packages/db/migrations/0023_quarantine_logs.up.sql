-- Location quarantine (R-GEO-3) and ingestion failure log (R-KB-6). Owner: backend-ingestion.

-- One entry per unresolved location label (normalised key) and country. Entries are never deleted: once mapped
-- they stay as 'resolved' with who mapped them and how many records were re-integrated.
CREATE TABLE location_quarantine (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  country_id           uuid NOT NULL REFERENCES countries (id),
  location_key         text NOT NULL,
  label                text NOT NULL,                    -- label as first received (display)
  parts                jsonb NOT NULL DEFAULT '{}'::jsonb, -- region / district / commune labels as received
  level_hint           text,                             -- deepest level the label was given for
  project_ids          uuid[] NOT NULL DEFAULT '{}',
  form_ids             uuid[] NOT NULL DEFAULT '{}',
  occurrences          integer NOT NULL DEFAULT 0,
  status               text NOT NULL DEFAULT 'open',
  reason               text NOT NULL DEFAULT 'no_match',  -- no_match | ambiguous | outside_boundaries
  resolved_unit_id     uuid REFERENCES admin_units (id),
  resolved_by          uuid,
  resolved_at          timestamptz,
  reintegrated_count   integer NOT NULL DEFAULT 0,
  first_seen_at        timestamptz NOT NULL DEFAULT now(),
  last_seen_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT location_quarantine_status_chk CHECK (status IN ('open', 'resolved')),
  CONSTRAINT location_quarantine_reason_chk CHECK (reason IN ('no_match', 'ambiguous', 'outside_boundaries'))
);
CREATE UNIQUE INDEX location_quarantine_key_uq ON location_quarantine (country_id, location_key);
CREATE INDEX location_quarantine_status_idx ON location_quarantine (country_id, status);
CREATE TRIGGER location_quarantine_no_delete BEFORE DELETE ON location_quarantine FOR EACH ROW EXECUTE FUNCTION ingestion_reject_delete();

CREATE TABLE ingestion_logs (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  country_id   uuid NOT NULL REFERENCES countries (id),
  form_id      uuid REFERENCES forms (id),
  kobo_uuid    uuid,
  source       text NOT NULL,
  result       text NOT NULL,
  error        text,
  error_code   text,
  retry_count  integer NOT NULL DEFAULT 0,
  details      jsonb,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ingestion_logs_source_chk CHECK (source IN ('webhook', 'catchup', 'schema_sync', 'discovery', 'reprocess', 'manual', 'connector')),
  CONSTRAINT ingestion_logs_result_chk CHECK (result IN ('success', 'duplicate', 'failure', 'quarantined', 'ignored', 'alert'))
);
CREATE INDEX ingestion_logs_country_idx ON ingestion_logs (country_id, created_at DESC);
CREATE INDEX ingestion_logs_form_idx ON ingestion_logs (form_id, created_at DESC);
CREATE INDEX ingestion_logs_failure_idx ON ingestion_logs (country_id, created_at DESC) WHERE result = 'failure';
