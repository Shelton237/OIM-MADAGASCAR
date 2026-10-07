-- Core identity model: countries, projects, users, memberships, sessions, settings,
-- rate limits and the append-only audit log (R-AC-1..5, R-NF-11, R-NF-16).
-- The country dimension is carried by every business table (SRS 2.3).

CREATE TABLE countries (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text NOT NULL,                       -- ISO 3166-1 alpha-2
  name        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT countries_code_format CHECK (code ~ '^[A-Z]{2}$')
);
CREATE UNIQUE INDEX countries_code_uq ON countries (code);

CREATE TABLE projects (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  country_id   uuid NOT NULL REFERENCES countries (id),
  code         text NOT NULL,
  name         text NOT NULL,
  description  text,
  status       text NOT NULL DEFAULT 'active',
  settings     jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT projects_status_chk CHECK (status IN ('active', 'archived'))
);
CREATE UNIQUE INDEX projects_country_code_uq ON projects (country_id, code);

CREATE TABLE users (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  country_id            uuid NOT NULL REFERENCES countries (id),
  email                 text NOT NULL,
  name                  text NOT NULL,
  locale                text NOT NULL DEFAULT 'fr',
  status                text NOT NULL DEFAULT 'active',
  -- Authentication source: 'local' today; 'oidc' / 'saml' later without schema change (R-AC-4).
  auth_provider         text NOT NULL DEFAULT 'local',
  external_id           text,
  password_hash         text,
  password_changed_at   timestamptz,
  must_change_password  boolean NOT NULL DEFAULT false,
  failed_login_count    integer NOT NULL DEFAULT 0,
  locked_until          timestamptz,
  last_login_at         timestamptz,
  -- MFA-ready: columns exist, no second factor is implemented yet.
  mfa_enabled           boolean NOT NULL DEFAULT false,
  mfa_secret_encrypted  text,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT users_email_lower CHECK (email = lower(email)),
  CONSTRAINT users_status_chk CHECK (status IN ('active', 'disabled')),
  CONSTRAINT users_locale_chk CHECK (locale IN ('fr', 'en')),
  CONSTRAINT users_local_has_hash CHECK (auth_provider <> 'local' OR password_hash IS NOT NULL)
);
CREATE UNIQUE INDEX users_email_uq ON users (email);
CREATE UNIQUE INDEX users_external_uq ON users (auth_provider, external_id) WHERE external_id IS NOT NULL;
CREATE INDEX users_country_idx ON users (country_id);

CREATE TABLE memberships (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- NULL only for the platform-wide administrator role.
  project_id  uuid REFERENCES projects (id) ON DELETE CASCADE,
  role        text NOT NULL,
  granted_by  uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT memberships_role_chk CHECK (role IN ('country_analyst', 'hq_reviewer', 'project_manager', 'administrator')),
  CONSTRAINT memberships_scope_chk CHECK ((role = 'administrator') = (project_id IS NULL))
);
CREATE UNIQUE INDEX memberships_project_uq ON memberships (user_id, project_id, role) WHERE project_id IS NOT NULL;
CREATE UNIQUE INDEX memberships_global_uq ON memberships (user_id, role) WHERE project_id IS NULL;
CREATE INDEX memberships_project_idx ON memberships (project_id);

CREATE TABLE sessions (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id               uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  token_hash            text NOT NULL,             -- SHA-256 of the opaque cookie value
  created_at            timestamptz NOT NULL DEFAULT now(),
  last_seen_at          timestamptz NOT NULL DEFAULT now(),
  expires_at            timestamptz NOT NULL,      -- idle expiry, slides on activity
  absolute_expires_at   timestamptz NOT NULL,
  revoked_at            timestamptz,
  mfa_verified_at       timestamptz,
  ip                    text,
  user_agent            text
);
CREATE UNIQUE INDEX sessions_token_uq ON sessions (token_hash);
CREATE INDEX sessions_user_idx ON sessions (user_id);

-- Administrator-editable settings (authentication policy, ...), per country.
CREATE TABLE settings (
  country_id  uuid NOT NULL REFERENCES countries (id),
  key         text NOT NULL,
  value       jsonb NOT NULL,
  updated_by  uuid REFERENCES users (id) ON DELETE SET NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (country_id, key)
);

-- Fixed-window counters shared by every web container (R-NF-12).
CREATE TABLE rate_limits (
  key           text PRIMARY KEY,                  -- hashed bucket key
  window_start  timestamptz NOT NULL DEFAULT now(),
  count         integer NOT NULL DEFAULT 0
);

CREATE TABLE audit_events (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  occurred_at     timestamptz NOT NULL DEFAULT now(),
  country_id      uuid REFERENCES countries (id),
  project_id      uuid REFERENCES projects (id),
  actor_id        uuid,                            -- no FK: the log must outlive any user row
  actor_email     text,
  action          text NOT NULL,
  entity_type     text NOT NULL,
  entity_id       text,
  previous_value  jsonb,
  new_value       jsonb,
  ip              text,
  request_id      text
);
CREATE INDEX audit_events_time_idx ON audit_events (occurred_at DESC, id DESC);
CREATE INDEX audit_events_entity_idx ON audit_events (entity_type, entity_id);
CREATE INDEX audit_events_project_idx ON audit_events (project_id, occurred_at DESC);
CREATE INDEX audit_events_actor_idx ON audit_events (actor_id);

-- Append-only enforcement at the database level: no UPDATE, DELETE or TRUNCATE (R-NF-16).
CREATE FUNCTION audit_events_reject_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_events is append-only (% rejected)', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER audit_events_no_update_delete
  BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION audit_events_reject_change();

CREATE TRIGGER audit_events_no_truncate
  BEFORE TRUNCATE ON audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION audit_events_reject_change();

-- Reference data: the single Phase 1 country.
INSERT INTO countries (code, name) VALUES ('MG', 'Madagascar');
