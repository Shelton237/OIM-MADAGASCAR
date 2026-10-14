-- Reverts 0078. Payloads already erased or minimised cannot be restored (only their markers are dropped). Webhook
-- bodies still in the inbox are lost: run a catch-up after a rollback.
DROP TABLE IF EXISTS ingestion_inbox;
ALTER TABLE submissions DROP CONSTRAINT IF EXISTS submissions_payload_purge_kind_chk;
ALTER TABLE submissions DROP COLUMN IF EXISTS payload_purge_kind;
ALTER TABLE submissions DROP COLUMN IF EXISTS payload_purged_at;
DROP TABLE IF EXISTS retention_policies;
