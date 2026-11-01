-- Webhook inbox: exclusion of personal questions before storage and shorter fallback life (ADR-0027; audit of
-- 2026-11-01, finding B4). Owner: ingestion (table of migration 0078; data-core informed).
--
-- Additive only (expand/contract): the running version ignores the new columns and keeps working on the new schema.
--   raw_personal_data_possible  true when the receiver could not apply the form's exclusion list (form unknown or not
--                               mapped to a project yet): the body is stored as received and processed first.
--   form_id                     the form the receiver matched, when it did (never required: the worker looks it up again).
--   expires_at                  the default falls from 7 days to 48 hours; the code always sets it (INBOX_FALLBACK_TTL_HOURS).
ALTER TABLE ingestion_inbox ADD COLUMN IF NOT EXISTS raw_personal_data_possible boolean NOT NULL DEFAULT false;
ALTER TABLE ingestion_inbox ADD COLUMN IF NOT EXISTS form_id uuid REFERENCES forms (id) ON DELETE SET NULL;
ALTER TABLE ingestion_inbox ALTER COLUMN expires_at SET DEFAULT now() + interval '48 hours';
-- Control query of the runbook (rows waiting without exclusion); tiny partial index.
CREATE INDEX IF NOT EXISTS ingestion_inbox_raw_idx ON ingestion_inbox (received_at) WHERE raw_personal_data_possible;
