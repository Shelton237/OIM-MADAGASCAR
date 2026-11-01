-- Reverts 0083. Nothing is lost: the columns only annotate rows that the worker deletes once processed.
DROP INDEX IF EXISTS ingestion_inbox_raw_idx;
ALTER TABLE ingestion_inbox ALTER COLUMN expires_at SET DEFAULT now() + interval '7 days';
ALTER TABLE ingestion_inbox DROP COLUMN IF EXISTS form_id;
ALTER TABLE ingestion_inbox DROP COLUMN IF EXISTS raw_personal_data_possible;
