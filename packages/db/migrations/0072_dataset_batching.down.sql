DROP TABLE IF EXISTS dataset_batching_rules;
DROP INDEX IF EXISTS datasets_batch_uq;
ALTER TABLE datasets DROP CONSTRAINT IF EXISTS datasets_batch_chk;
ALTER TABLE datasets DROP COLUMN IF EXISTS batch_seq;
ALTER TABLE datasets DROP COLUMN IF EXISTS batch_key;
