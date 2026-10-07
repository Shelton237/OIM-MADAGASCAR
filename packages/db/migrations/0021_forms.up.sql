-- KoBo connector configuration, mapped forms, versions and derived field definitions (R-KB-1, R-KB-2, R-KB-4, R-KB-8).
-- Owner: backend-ingestion.

CREATE TABLE kobo_connectors (
  country_id            uuid PRIMARY KEY REFERENCES countries (id),
  base_url              text,
  token_encrypted       text,                          -- AES-256-GCM, never returned by the API (R-NF-10)
  token_last4           text,
  webhook_secret_hash   text,                          -- SHA-256 of the shared secret presented by KoBo REST Services
  webhook_secret_last4  text,
  catch_up_interval_min integer NOT NULL DEFAULT 15,
  alert_after_failures  integer NOT NULL DEFAULT 3,
  alert_recipients      text[] NOT NULL DEFAULT '{}',
  auth_status           text NOT NULL DEFAULT 'unconfigured',
  last_error            text,
  last_checked_at       timestamptz,
  consecutive_failures  integer NOT NULL DEFAULT 0,
  alerted_at            timestamptz,
  last_webhook_at       timestamptz,
  last_catchup_at       timestamptz,
  updated_by            uuid,
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT kobo_connectors_status_chk CHECK (auth_status IN ('unconfigured', 'ok', 'error', 'unauthorized')),
  CONSTRAINT kobo_connectors_interval_chk CHECK (catch_up_interval_min BETWEEN 1 AND 1440),
  CONSTRAINT kobo_connectors_alert_chk CHECK (alert_after_failures >= 1)
);

CREATE TABLE forms (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  country_id            uuid NOT NULL REFERENCES countries (id),
  asset_uid             text NOT NULL,
  xform_id_string       text,
  name                  text NOT NULL,
  project_id            uuid REFERENCES projects (id),      -- mapping form -> project (R-KB-1)
  kobo_status           text NOT NULL DEFAULT 'unknown',     -- deployed, draft, archived as reported by KoBo
  attachments_policy    text NOT NULL DEFAULT 'reference',   -- R-KB-7: reference | copy
  normalisation         jsonb NOT NULL DEFAULT '{}'::jsonb,  -- where time, place and subject are found in this form
  current_version_id    uuid,
  catch_up_cursor       timestamptz,
  last_catchup_at       timestamptz,
  last_submission_at    timestamptz,
  consecutive_failures  integer NOT NULL DEFAULT 0,
  alerted_at            timestamptz,
  last_error            text,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT forms_attachments_chk CHECK (attachments_policy IN ('reference', 'copy'))
);
CREATE UNIQUE INDEX forms_asset_uq ON forms (country_id, asset_uid);
CREATE INDEX forms_xform_idx ON forms (country_id, xform_id_string);
CREATE INDEX forms_project_idx ON forms (project_id);
CREATE TRIGGER forms_no_delete BEFORE DELETE ON forms FOR EACH ROW EXECUTE FUNCTION ingestion_reject_delete();

CREATE TABLE form_versions (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  form_id          uuid NOT NULL REFERENCES forms (id),
  version_number   integer NOT NULL,
  kobo_version_id  text NOT NULL,                  -- value found in __version__ of submissions
  content          jsonb NOT NULL,                 -- survey, choices, settings as returned by KoBo; immutable
  content_hash     text NOT NULL,
  field_count      integer NOT NULL DEFAULT 0,
  changes          jsonb,                          -- summary of the differences with the previous version
  status           text NOT NULL DEFAULT 'active',
  deployed_at      timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  archived_at      timestamptz,
  CONSTRAINT form_versions_status_chk CHECK (status IN ('active', 'archived'))
);
CREATE UNIQUE INDEX form_versions_number_uq ON form_versions (form_id, version_number);
CREATE UNIQUE INDEX form_versions_kobo_uq ON form_versions (form_id, kobo_version_id);
CREATE UNIQUE INDEX form_versions_active_uq ON form_versions (form_id) WHERE status = 'active';

ALTER TABLE forms ADD CONSTRAINT forms_current_version_fk FOREIGN KEY (current_version_id) REFERENCES form_versions (id);

-- Versions are history (R-KB-4): never deleted, and their definition never changes (only status / archived_at).
CREATE FUNCTION form_versions_protect() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'form versions are never deleted' USING ERRCODE = '23001';
  END IF;
  IF NEW.content IS DISTINCT FROM OLD.content OR NEW.kobo_version_id <> OLD.kobo_version_id
     OR NEW.form_id <> OLD.form_id OR NEW.version_number <> OLD.version_number THEN
    RAISE EXCEPTION 'a form version is immutable' USING ERRCODE = '23001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER form_versions_protect BEFORE UPDATE OR DELETE ON form_versions FOR EACH ROW EXECUTE FUNCTION form_versions_protect();

CREATE TABLE form_fields (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  form_version_id  uuid NOT NULL REFERENCES form_versions (id),
  path             text NOT NULL,                  -- group-qualified name, stable across versions
  name             text NOT NULL,
  kind             text NOT NULL,                  -- question | group | repeat
  type             text NOT NULL,                  -- KoBo question type
  data_type        text NOT NULL,                  -- normalised: text, integer, decimal, date, datetime, time, select_one, select_multiple, geopoint, geotrace, geoshape, file, boolean, note
  label            jsonb NOT NULL DEFAULT '{}'::jsonb,   -- by language
  required         boolean NOT NULL DEFAULT false,
  choice_list      text,
  parent_path      text,                           -- enclosing group or repeat
  repeat_path      text,                           -- nearest enclosing repeat group, if any
  position         integer NOT NULL,
  CONSTRAINT form_fields_kind_chk CHECK (kind IN ('question', 'group', 'repeat'))
);
CREATE UNIQUE INDEX form_fields_path_uq ON form_fields (form_version_id, path);

CREATE TABLE form_choices (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  form_version_id  uuid NOT NULL REFERENCES form_versions (id),
  list_name        text NOT NULL,
  name             text NOT NULL,
  label            jsonb NOT NULL DEFAULT '{}'::jsonb,
  position         integer NOT NULL
);
CREATE UNIQUE INDEX form_choices_uq ON form_choices (form_version_id, list_name, name);
