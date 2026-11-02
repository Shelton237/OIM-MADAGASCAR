-- Validated data feed for Power BI and other partner tools (ADR-0029, docs/api/integrations.md "Validated data feed").
-- Owner: workflow-reports (integrations area). Additive only (expand / contract).

-- One token per partner (ministry, WHO, cluster...). The token itself is never stored: only its SHA-256.
CREATE TABLE feed_tokens (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  country_id      uuid NOT NULL REFERENCES countries (id),
  project_id      uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  label           text NOT NULL,                      -- partner name shown in the console
  token_sha256    text NOT NULL,
  token_hint      text NOT NULL,                      -- first characters of the token (identification, never enough to use it)
  -- { collections: [...], levels: [...], allowUrlKey: boolean }
  scope           jsonb NOT NULL DEFAULT '{}'::jsonb,
  expires_at      timestamptz,
  revoked_at      timestamptz,
  revoked_by      uuid REFERENCES users (id) ON DELETE SET NULL,
  last_access_at  timestamptz,
  request_count   bigint NOT NULL DEFAULT 0,
  row_count       bigint NOT NULL DEFAULT 0,
  -- UTC day whose accesses were last summarised in the audit log (feed.read, one event per token and day).
  audit_day       date,
  created_by      uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX feed_tokens_sha_uq ON feed_tokens (token_sha256);
CREATE INDEX feed_tokens_project_idx ON feed_tokens (project_id, created_at DESC);

-- One row per request served (or refused once the token was identified): the access journal of the console.
CREATE TABLE feed_access_log (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  token_id      uuid NOT NULL REFERENCES feed_tokens (id) ON DELETE CASCADE,
  project_id    uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  accessed_at   timestamptz NOT NULL DEFAULT now(),
  collection    text NOT NULL,
  format        text NOT NULL,                        -- json | csv | metadata
  -- Period filter of the request when one was given: { from, to }.
  period        jsonb,
  status        integer NOT NULL,                     -- HTTP status answered
  row_count     integer NOT NULL DEFAULT 0,
  duration_ms   integer NOT NULL DEFAULT 0,
  ip            text
);
CREATE INDEX feed_access_log_token_idx ON feed_access_log (token_id, accessed_at DESC);
