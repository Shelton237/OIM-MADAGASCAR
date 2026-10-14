-- Retention and minimisation of personal data (R-NF-14, R-NF-15, Malagasy law 2014-038; ADR-0022).
-- Owner: data-core. Read by the daily purge job of the worker (packages/db/src/retention.ts).

-- Per-project retention. A project without a row uses the defaults below.
--   superseded_payload_days: raw payload of a superseded revision or of a submission deleted in KoBo is erased after N days.
--   raw_payload_months:      every raw payload older than N months is minimised (only the questions read by the
--                            indicators and the normalisation are kept); NULL = keep (default).
--   ai_log_days:             AI payload logs are deleted after N days (the audit event keeps the payload hash).
--   notification_days:       sent or failed notifications (outbox, alert notifications) are deleted after N days.
CREATE TABLE retention_policies (
  project_id               uuid PRIMARY KEY REFERENCES projects (id) ON DELETE CASCADE,
  superseded_payload_days  integer NOT NULL DEFAULT 180,
  raw_payload_months       integer,
  ai_log_days              integer NOT NULL DEFAULT 365,
  notification_days        integer NOT NULL DEFAULT 90,
  updated_by               uuid REFERENCES users (id) ON DELETE SET NULL,
  updated_at               timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT retention_policies_superseded_chk CHECK (superseded_payload_days BETWEEN 1 AND 3650),
  CONSTRAINT retention_policies_raw_chk CHECK (raw_payload_months IS NULL OR raw_payload_months BETWEEN 1 AND 240),
  CONSTRAINT retention_policies_ai_chk CHECK (ai_log_days BETWEEN 1 AND 3650),
  CONSTRAINT retention_policies_notification_chk CHECK (notification_days BETWEEN 1 AND 3650)
);

-- Marks a submission whose raw payload was erased ('{}') or minimised. The normalised columns stay.
ALTER TABLE submissions ADD COLUMN payload_purged_at timestamptz;
ALTER TABLE submissions ADD COLUMN payload_purge_kind text;
ALTER TABLE submissions ADD CONSTRAINT submissions_payload_purge_kind_chk CHECK (payload_purge_kind IS NULL OR payload_purge_kind IN ('erased', 'minimised'));

-- Raw webhook bodies waiting for the worker. The pg-boss job carries only the row id, so personal data (before the
-- exclusion of fields) never sits in the job tables; the row is deleted once processed, and after expires_at at the latest.
CREATE TABLE ingestion_inbox (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  country_id   uuid NOT NULL REFERENCES countries (id),
  kobo_uuid    uuid NOT NULL,
  payload      jsonb NOT NULL,
  received_at  timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL DEFAULT now() + interval '7 days'
);
CREATE INDEX ingestion_inbox_expires_idx ON ingestion_inbox (expires_at);
CREATE INDEX ingestion_inbox_uuid_idx ON ingestion_inbox (kobo_uuid);
