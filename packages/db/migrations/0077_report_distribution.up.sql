-- Scheduled reports and distribution by e-mail (bulletins), optional PDF copy of a version (ADR-0021,
-- docs/api/integrations.md "Scheduled reports and distribution"). Owner: workflow-reports (integrations area).

-- Distribution settings of a report: { enabled, schedule, onPublish, recipients, formats, annexTemplateId,
-- configuredBy, updatedAt }. next_run_at drives the schedule; publish_watermark is the last batch publication seen.
ALTER TABLE reports ADD COLUMN distribution jsonb;
ALTER TABLE reports ADD COLUMN next_run_at timestamptz;
ALTER TABLE reports ADD COLUMN last_scheduled_at timestamptz;
ALTER TABLE reports ADD COLUMN publish_watermark timestamptz;
CREATE INDEX reports_next_run_idx ON reports (next_run_at) WHERE next_run_at IS NOT NULL;

-- One row per e-mail sent (or held back) with the files of one period. Doubles as the queue of the worker.
CREATE TABLE report_deliveries (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  country_id        uuid NOT NULL REFERENCES countries (id),
  project_id        uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  report_id         uuid NOT NULL REFERENCES reports (id) ON DELETE CASCADE,
  trigger           text NOT NULL,
  -- { start, end, label, type } of the report period sent.
  period            jsonb NOT NULL,
  period_key        text NOT NULL,
  recipients        jsonb NOT NULL DEFAULT '[]'::jsonb,
  formats           text[] NOT NULL,
  -- Versions (report_runs) generated for this delivery: the report's template, and the annex template if any.
  run_ids           uuid[] NOT NULL DEFAULT '{}',
  status            text NOT NULL DEFAULT 'queued',
  -- Why a delivery was held back or failed: provisional_data, ai_draft_not_reviewed, not_authorised, mail_not_configured...
  reason            text,
  error             text,
  attempts          integer NOT NULL DEFAULT 0,
  next_attempt_at   timestamptz NOT NULL DEFAULT now(),
  -- [{ name, format, sha256, size }] of the attachments actually sent.
  files             jsonb NOT NULL DEFAULT '[]'::jsonb,
  requested_by      uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  started_at        timestamptz,
  finished_at       timestamptz,
  CONSTRAINT report_deliveries_trigger_chk CHECK (trigger IN ('manual', 'scheduled', 'on_publish')),
  CONSTRAINT report_deliveries_status_chk CHECK (status IN ('queued', 'generating', 'retry_wait', 'sent', 'blocked', 'failed')),
  CONSTRAINT report_deliveries_formats_chk CHECK (formats <@ ARRAY['docx', 'xlsx', 'pdf']::text[] AND cardinality(formats) >= 1)
);
-- An automatic trigger sends a period once per report (a manual send can always be repeated).
CREATE UNIQUE INDEX report_deliveries_auto_uq ON report_deliveries (report_id, trigger, period_key) WHERE trigger <> 'manual';
CREATE INDEX report_deliveries_report_idx ON report_deliveries (report_id, created_at DESC);
CREATE INDEX report_deliveries_queue_idx ON report_deliveries (next_attempt_at) WHERE status IN ('queued', 'generating', 'retry_wait');

-- Optional PDF copy of a version (Gotenberg), and the delivery a version was generated for.
ALTER TABLE report_runs ADD COLUMN pdf_requested boolean NOT NULL DEFAULT false;
ALTER TABLE report_runs ADD COLUMN pdf_file bytea;
ALTER TABLE report_runs ADD COLUMN pdf_file_name text;
ALTER TABLE report_runs ADD COLUMN pdf_sha256 text;
ALTER TABLE report_runs ADD COLUMN delivery_id uuid REFERENCES report_deliveries (id) ON DELETE SET NULL;
