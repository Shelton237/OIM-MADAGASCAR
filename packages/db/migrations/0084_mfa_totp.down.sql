-- Reverts 0084. Enrolled factors are lost: every user falls back to password only (users.mfa_enabled is reset so the
-- previous version, which cannot verify a factor, does not leave those sessions pending for ever).
UPDATE users SET mfa_enabled = false WHERE mfa_enabled;
ALTER TABLE users DROP COLUMN IF EXISTS mfa_grace_started_at;
DROP TABLE IF EXISTS trusted_devices;
DROP TABLE IF EXISTS mfa_recovery_codes;
DROP TABLE IF EXISTS user_mfa;
