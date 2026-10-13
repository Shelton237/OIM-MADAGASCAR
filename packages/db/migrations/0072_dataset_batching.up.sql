-- Automatic grouping of ingested submissions into datasets (lots), per project (docs/api/workflow.md "Automatic batching").
-- Owner: backend-core.

-- A dataset created by the batching rule carries its grouping key (period, split value) and a sequence number:
-- 1 for the first batch of a key, 2, 3... for follow-up batches of late arrivals once the previous one is closed
-- (under review or later). Datasets created by hand or by the demo seed keep both columns NULL and are never
-- touched by the batching job.
ALTER TABLE datasets ADD COLUMN batch_key text;
ALTER TABLE datasets ADD COLUMN batch_seq integer;
ALTER TABLE datasets ADD CONSTRAINT datasets_batch_chk
  CHECK ((batch_key IS NULL) = (batch_seq IS NULL) AND (batch_seq IS NULL OR batch_seq >= 1));
CREATE UNIQUE INDEX datasets_batch_uq ON datasets (project_id, batch_key, batch_seq) WHERE batch_key IS NOT NULL;

-- Batching rule of a project (validated by batchingRuleSchema in packages/db/src/batching.ts). A project without
-- a row uses the defaults: weekly (ISO weeks, Monday start), split by form, automatic, new batches provisional.
CREATE TABLE dataset_batching_rules (
  project_id  uuid PRIMARY KEY REFERENCES projects (id) ON DELETE CASCADE,
  country_id  uuid NOT NULL REFERENCES countries (id),
  rule        jsonb NOT NULL,      -- { period, splitBy, timezone, autoCreate, initialState, labelPattern }
  updated_by  uuid REFERENCES users (id) ON DELETE SET NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX dataset_batching_rules_country_idx ON dataset_batching_rules (country_id);
