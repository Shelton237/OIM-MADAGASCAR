-- Generic outbound export layer (R-IO-1..5) and connector state (R-DH-1..4).
-- Owner: backend-integrations (migration range 0060-0079).

CREATE TABLE export_targets (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  country_id        uuid NOT NULL REFERENCES countries (id),
  project_id        uuid REFERENCES projects (id) ON DELETE CASCADE,   -- NULL = every project of the country
  name              text NOT NULL,
  kind              text NOT NULL,
  config            jsonb NOT NULL DEFAULT '{}'::jsonb,                -- non secret connector settings
  secret_encrypted  text,                                              -- AES-256-GCM, never returned
  secret_hint       text,
  exportable_states text[] NOT NULL DEFAULT ARRAY['validated', 'published'],
  trigger           text NOT NULL DEFAULT 'manual',
  schedule          jsonb,
  next_run_at       timestamptz,
  last_scheduled_at timestamptz,
  enabled           boolean NOT NULL DEFAULT true,
  live_enabled      boolean NOT NULL DEFAULT false,
  created_by        uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT export_targets_trigger_chk CHECK (trigger IN ('manual', 'scheduled', 'on_publish')),
  CONSTRAINT export_targets_states_chk CHECK (cardinality(exportable_states) >= 1)
);
CREATE UNIQUE INDEX export_targets_name_uq ON export_targets (country_id, name);
CREATE INDEX export_targets_due_idx ON export_targets (next_run_at) WHERE enabled AND trigger = 'scheduled';

-- Indicator to target element mapping: editable configuration (R-IO-5, R-DH-2).
CREATE TABLE export_mappings (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  target_id        uuid NOT NULL REFERENCES export_targets (id) ON DELETE CASCADE,
  indicator_code   text NOT NULL,
  target_element   text NOT NULL,
  target_options   jsonb NOT NULL DEFAULT '{}'::jsonb,
  transform        jsonb NOT NULL DEFAULT '{"scale": 1, "integer": false}'::jsonb,
  enabled          boolean NOT NULL DEFAULT true,
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX export_mappings_uq ON export_mappings (target_id, indicator_code);

-- Administrative unit to target organisation unit. Used when the geographic reference (ingestion) has no attribute for it.
CREATE TABLE export_unit_mappings (
  target_id    uuid NOT NULL REFERENCES export_targets (id) ON DELETE CASCADE,
  unit_code    text NOT NULL,
  target_unit  text NOT NULL,
  PRIMARY KEY (target_id, unit_code)
);

-- A transmission and its attempts. Also the work queue of the worker (status queued / retry_wait).
CREATE TABLE export_jobs (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  country_id       uuid NOT NULL REFERENCES countries (id),
  target_id        uuid NOT NULL REFERENCES export_targets (id) ON DELETE CASCADE,
  project_id       uuid NOT NULL REFERENCES projects (id),
  trigger          text NOT NULL DEFAULT 'manual',
  mode             text NOT NULL,
  scope            jsonb NOT NULL,                  -- period, unit codes, states requested
  status           text NOT NULL DEFAULT 'queued',
  idempotency_key  text NOT NULL,
  retry_of         uuid REFERENCES export_jobs (id) ON DELETE SET NULL,
  payload          jsonb,                           -- payload as built (secret free); reference for audit (R-IO-3)
  payload_sha256   text,
  row_count        integer,
  excluded_count   integer NOT NULL DEFAULT 0,
  summary          jsonb,                           -- import summary returned by the target (R-DH-3)
  artifact         bytea,                           -- file produced by file based connectors
  artifact_name    text,
  artifact_type    text,
  attempts         integer NOT NULL DEFAULT 0,
  max_attempts     integer NOT NULL DEFAULT 5,
  next_attempt_at  timestamptz NOT NULL DEFAULT now(),
  error            text,
  requested_by     uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  started_at       timestamptz,
  finished_at      timestamptz,
  CONSTRAINT export_jobs_mode_chk CHECK (mode IN ('dry_run', 'live')),
  CONSTRAINT export_jobs_status_chk CHECK (status IN ('queued', 'running', 'succeeded', 'partial', 'failed', 'dry_run', 'retry_wait', 'refused'))
);
CREATE INDEX export_jobs_queue_idx ON export_jobs (next_attempt_at) WHERE status IN ('queued', 'retry_wait');
CREATE INDEX export_jobs_target_idx ON export_jobs (target_id, created_at DESC);
CREATE INDEX export_jobs_idem_idx ON export_jobs (target_id, idempotency_key);

-- What was last transmitted for each target data point: a re-send skips unchanged values and cannot create duplicates (R-DH-4).
CREATE TABLE export_ledger (
  target_id     uuid NOT NULL REFERENCES export_targets (id) ON DELETE CASCADE,
  point_key     text NOT NULL,        -- element|unit|period|options
  value_hash    text NOT NULL,
  last_job_id   uuid REFERENCES export_jobs (id) ON DELETE SET NULL,
  sent_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (target_id, point_key)
);
