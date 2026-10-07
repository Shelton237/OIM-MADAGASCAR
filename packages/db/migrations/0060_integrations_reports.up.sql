-- Reports (R-RP-1..8): uploaded templates, report versions, optional AI narrative with its audit trail.
-- Owner: backend-integrations (migration range 0060-0079).

CREATE TABLE report_templates (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  country_id    uuid NOT NULL REFERENCES countries (id),
  name          text NOT NULL,
  format        text NOT NULL,
  version       integer NOT NULL DEFAULT 1,
  content       bytea NOT NULL,
  sha256        text NOT NULL,
  size_bytes    integer NOT NULL,
  -- Named fields found in the file at upload time: [{ "name": "ind.CODE", "kind": "value|loop|meta|narrative|other" }]
  placeholders  jsonb NOT NULL DEFAULT '[]'::jsonb,
  active        boolean NOT NULL DEFAULT true,
  uploaded_by   uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT report_templates_format_chk CHECK (format IN ('docx', 'xlsx')),
  CONSTRAINT report_templates_version_pos CHECK (version >= 1)
);
CREATE UNIQUE INDEX report_templates_name_version_uq ON report_templates (country_id, name, version);

-- Per-project switches of the integrations area. AI narrative is disabled unless a row says otherwise (R-RP-5).
CREATE TABLE project_report_settings (
  project_id  uuid PRIMARY KEY REFERENCES projects (id) ON DELETE CASCADE,
  ai_enabled  boolean NOT NULL DEFAULT false,
  updated_by  uuid REFERENCES users (id) ON DELETE SET NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- AI provider of a country (R-RP-6). The key is encrypted at rest (AES-256-GCM) and never returned.
CREATE TABLE ai_providers (
  country_id         uuid PRIMARY KEY REFERENCES countries (id),
  endpoint           text NOT NULL,
  model              text NOT NULL,
  protocol           text NOT NULL DEFAULT 'chat_completions',
  api_key_encrypted  text,
  api_key_hint       text,
  timeout_seconds    integer NOT NULL DEFAULT 60,
  updated_by         uuid REFERENCES users (id) ON DELETE SET NULL,
  updated_at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE reports (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  country_id   uuid NOT NULL REFERENCES countries (id),
  project_id   uuid NOT NULL REFERENCES projects (id),
  template_id  uuid NOT NULL REFERENCES report_templates (id),
  title        text NOT NULL,
  parameters   jsonb NOT NULL,
  created_by   uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reports_project_idx ON reports (project_id, created_at DESC);

-- One row per generated version (R-RP-8). The table doubles as the work queue of the worker (status queued).
CREATE TABLE report_runs (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id              uuid NOT NULL REFERENCES reports (id) ON DELETE CASCADE,
  version_no             integer NOT NULL,
  template_id            uuid NOT NULL REFERENCES report_templates (id),
  template_sha256        text NOT NULL,
  parameters             jsonb NOT NULL,
  include_pending_drafts boolean NOT NULL DEFAULT false,
  -- Data state used: states, data cut-off, batch ids, provisional flag, hash of the values.
  data_state             jsonb,
  status                 text NOT NULL DEFAULT 'queued',
  file                   bytea,
  file_name              text,
  file_sha256            text,
  file_size              integer,
  warnings               jsonb NOT NULL DEFAULT '[]'::jsonb,
  ai_draft_ids           jsonb NOT NULL DEFAULT '[]'::jsonb,
  error                  text,
  requested_by           uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at             timestamptz NOT NULL DEFAULT now(),
  started_at             timestamptz,
  finished_at            timestamptz,
  CONSTRAINT report_runs_status_chk CHECK (status IN ('queued', 'running', 'succeeded', 'failed'))
);
CREATE UNIQUE INDEX report_runs_version_uq ON report_runs (report_id, version_no);
CREATE INDEX report_runs_queue_idx ON report_runs (created_at) WHERE status = 'queued';

-- Every request sent to an AI provider, with the exact payload (R-RP-7).
CREATE TABLE ai_payload_logs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  country_id      uuid NOT NULL REFERENCES countries (id),
  project_id      uuid NOT NULL REFERENCES projects (id),
  report_id       uuid REFERENCES reports (id) ON DELETE SET NULL,
  requested_by    uuid REFERENCES users (id) ON DELETE SET NULL,
  endpoint        text NOT NULL,
  model           text NOT NULL,
  payload         jsonb NOT NULL,
  payload_sha256  text NOT NULL,
  status          text NOT NULL DEFAULT 'sending',
  response_text   text,
  error           text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  completed_at    timestamptz,
  CONSTRAINT ai_payload_logs_status_chk CHECK (status IN ('sending', 'sent', 'failed'))
);
CREATE INDEX ai_payload_logs_project_idx ON ai_payload_logs (project_id, created_at DESC);

CREATE TABLE report_ai_drafts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id       uuid NOT NULL REFERENCES reports (id) ON DELETE CASCADE,
  section_key     text NOT NULL,
  text            text NOT NULL,
  original_text   text NOT NULL,
  status          text NOT NULL DEFAULT 'pending',
  payload_log_id  uuid REFERENCES ai_payload_logs (id) ON DELETE SET NULL,
  model           text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  reviewed_by     uuid REFERENCES users (id) ON DELETE SET NULL,
  reviewed_at     timestamptz,
  CONSTRAINT report_ai_drafts_status_chk CHECK (status IN ('pending', 'accepted', 'edited', 'rejected'))
);
CREATE INDEX report_ai_drafts_report_idx ON report_ai_drafts (report_id, section_key);
