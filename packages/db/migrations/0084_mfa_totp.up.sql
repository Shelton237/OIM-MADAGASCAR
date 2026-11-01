-- Second factor TOTP (ADR-0028, audit B5). Additive only (expand): the running version keeps working, nothing is
-- renamed or dropped. users.mfa_enabled (0001) stays the quick flag read by the session check; the secret itself moves
-- to a per-method table so that another factor can be added later without touching users. users.mfa_secret_encrypted
-- (0001) is left in place, unused, and will be removed by a later contract migration.

CREATE TABLE user_mfa (
  user_id           uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  method            text NOT NULL DEFAULT 'totp',
  -- AES-256-GCM sealed base32 secret (secrets.ts); never returned once the enrolment is confirmed.
  secret_encrypted  text NOT NULL,
  -- NULL while the enrolment waits for its first valid code; the factor only counts once confirmed.
  confirmed_at      timestamptz,
  -- Last accepted time step: a code is never accepted twice (RFC 6238 section 5.2).
  last_used_step    bigint,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_mfa_method_chk CHECK (method IN ('totp'))
);

CREATE TABLE mfa_recovery_codes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- Keyed hash (HMAC-SHA256 under a key derived from SECRET_KEY): a database dump alone cannot test codes offline.
  code_hash   text NOT NULL,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX mfa_recovery_codes_user_hash_uq ON mfa_recovery_codes (user_id, code_hash);
CREATE INDEX mfa_recovery_codes_user_idx ON mfa_recovery_codes (user_id) WHERE used_at IS NULL;

CREATE TABLE trusted_devices (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- SHA-256 of the opaque cookie value, like sessions.token_hash.
  token_hash    text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_used_at  timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  revoked_at    timestamptz,
  ip            text,
  user_agent    text
);
CREATE UNIQUE INDEX trusted_devices_token_uq ON trusted_devices (token_hash);
CREATE INDEX trusted_devices_user_idx ON trusted_devices (user_id);

-- First sign-in at which the obligation (MFA_REQUIRED_ROLES) was noticed without a factor: start of the grace period.
ALTER TABLE users ADD COLUMN mfa_grace_started_at timestamptz;
