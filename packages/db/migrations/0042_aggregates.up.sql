-- Pre-computed aggregates (R-NF-7, BE-21). Screens read these tables, never the submissions.
--
-- One row per (indicator, grain, period, unit level, unit, site, data state, category). All stored
-- measures are ADDITIVE: ratios keep the numerator in `value` and the denominator in `denominator` and are
-- divided at read time, so any roll-up (periods, units) stays exact. `category` is '' except for `breakdown`
-- indicators, which add one row per answer plus the reserved categories '__base__' (records that answered)
-- and '__missing__' (records without an answer).
--
-- unit_level 'country' has no unit; 'region'|'district'|'commune' carry unit_id; 'site' carries site_id and the
-- most specific unit of the site in unit_id.

CREATE TABLE indicator_aggregates (
  project_id    uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  indicator_id  uuid NOT NULL REFERENCES indicators (id) ON DELETE CASCADE,
  grain         text NOT NULL,
  period_start  date NOT NULL,              -- day, ISO week (Monday) or first day of the month
  unit_level    text NOT NULL,
  unit_id       uuid,
  site_id       uuid,
  state         text NOT NULL,
  category      text NOT NULL DEFAULT '',
  value         numeric NOT NULL,
  denominator   numeric,
  n_records     integer NOT NULL,
  CONSTRAINT indicator_aggregates_grain_chk CHECK (grain IN ('day', 'week', 'month')),
  CONSTRAINT indicator_aggregates_level_chk CHECK (unit_level IN ('country', 'region', 'district', 'commune', 'site')),
  CONSTRAINT indicator_aggregates_state_chk CHECK (state IN ('ingested', 'provisional', 'under_review', 'validated', 'published'))
);
-- Natural key; also the access path of the map and series queries (indicator, grain, level, period range).
CREATE UNIQUE INDEX indicator_aggregates_key ON indicator_aggregates
  (indicator_id, grain, unit_level, period_start,
   COALESCE(unit_id, '00000000-0000-0000-0000-000000000000'::uuid),
   COALESCE(site_id, '00000000-0000-0000-0000-000000000000'::uuid), state, category);
-- Incremental refresh deletes and rewrites whole periods.
CREATE INDEX indicator_aggregates_period_idx ON indicator_aggregates (indicator_id, grain, period_start);
-- One unit / one site over time (side panel, thresholds on one target).
CREATE INDEX indicator_aggregates_unit_idx ON indicator_aggregates (indicator_id, grain, unit_level, unit_id, period_start);
CREATE INDEX indicator_aggregates_site_idx ON indicator_aggregates (indicator_id, grain, site_id, period_start) WHERE site_id IS NOT NULL;

-- Freshness of the aggregates per indicator: the "data as of" timestamp of every widget (R-DB-6).
CREATE TABLE indicator_runs (
  indicator_id          uuid PRIMARY KEY REFERENCES indicators (id) ON DELETE CASCADE,
  project_id            uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  computed_at           timestamptz NOT NULL,        -- last time the aggregates were verified up to date
  changed_at            timestamptz,                 -- last time they actually changed
  last_full_rebuild_at  timestamptz,
  definition_version    integer NOT NULL
);
CREATE INDEX indicator_runs_project_idx ON indicator_runs (project_id);

-- Per-project worker state (incremental watermark of the observations).
CREATE TABLE analytics_state (
  project_id  uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  key         text NOT NULL,
  value       jsonb NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, key)
);
