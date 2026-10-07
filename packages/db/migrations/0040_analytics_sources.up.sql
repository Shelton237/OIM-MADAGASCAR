-- Analytics read interface (BE-20). The indicator engine never reads the submissions tables directly:
-- it reads three relations with a fixed column contract (see 0045 for the production bindings):
--
--   analytics_observations  one row per usable submission: where, when, lot state, field values
--   analytics_units         administrative units (region > district > commune)
--   analytics_sites         monitoring sites (R-GEO-2)
--
-- The analytics_feed_* tables below have exactly the same columns. They are the seam used by the
-- synthetic data sets of the test suites (the engine takes the relation names as parameters) and
-- by demonstration seeds; production reads the views of 0045.

CREATE TABLE analytics_feed_units (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  country_id  uuid NOT NULL REFERENCES countries (id),
  level       text NOT NULL,
  code        text,
  name        text NOT NULL,
  parent_id   uuid REFERENCES analytics_feed_units (id),
  CONSTRAINT analytics_feed_units_level_chk CHECK (level IN ('region', 'district', 'commune'))
);
CREATE INDEX analytics_feed_units_parent_idx ON analytics_feed_units (parent_id);

CREATE TABLE analytics_feed_sites (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  country_id     uuid NOT NULL REFERENCES countries (id),
  project_id     uuid REFERENCES projects (id) ON DELETE CASCADE,
  code           text,
  name           text NOT NULL,
  site_type      text,
  lon            double precision,
  lat            double precision,
  admin_unit_id  uuid REFERENCES analytics_feed_units (id),
  status         text NOT NULL DEFAULT 'active'
);
CREATE INDEX analytics_feed_sites_project_idx ON analytics_feed_sites (project_id);

CREATE TABLE analytics_feed_observations (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),   -- the submission id
  country_id   uuid NOT NULL REFERENCES countries (id),
  project_id   uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  form_key     text NOT NULL,
  observed_at  timestamptz NOT NULL,
  observed_on  date NOT NULL,                                -- calendar day in the project time zone
  region_id    uuid,
  district_id  uuid,
  commune_id   uuid,
  site_id      uuid,
  state        text NOT NULL,                                -- state of the lot (dataset) the record belongs to
  dataset_id   uuid,
  data         jsonb NOT NULL DEFAULT '{}'::jsonb,           -- field values
  updated_at   timestamptz NOT NULL DEFAULT now(),           -- last change of the record or of its lot state
  CONSTRAINT analytics_feed_obs_state_chk CHECK (state IN ('ingested', 'provisional', 'under_review', 'validated', 'published', 'rejected'))
);
CREATE INDEX analytics_feed_obs_project_day_idx ON analytics_feed_observations (project_id, observed_on);
CREATE INDEX analytics_feed_obs_project_updated_idx ON analytics_feed_observations (project_id, updated_at);

-- Numeric reading of a JSON value: numbers, and strings that look like numbers; anything else is NULL.
CREATE FUNCTION analytics_num(v jsonb) RETURNS numeric
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE
    WHEN v IS NULL THEN NULL
    WHEN jsonb_typeof(v) = 'number' THEN (v #>> '{}')::numeric
    WHEN jsonb_typeof(v) = 'string' AND (v #>> '{}') ~ '^\s*-?[0-9]+(\.[0-9]+)?\s*$' THEN trim(v #>> '{}')::numeric
    ELSE NULL
  END
$$;

-- Same for text already extracted with ->> / #>>.
CREATE FUNCTION analytics_num_text(t text) RETURNS numeric
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN t ~ '^\s*-?[0-9]+(\.[0-9]+)?\s*$' THEN trim(t)::numeric ELSE NULL END
$$;
