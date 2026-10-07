-- Dashboards and widgets: configuration, never code (R-DB-1, R-DB-7).

CREATE TABLE dashboards (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  country_id      uuid NOT NULL REFERENCES countries (id),
  project_id      uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  name            text NOT NULL,
  description     text,
  owner_id        uuid REFERENCES users (id) ON DELETE SET NULL,
  shared          boolean NOT NULL DEFAULT false,      -- visible to every user of the project
  is_default      boolean NOT NULL DEFAULT false,      -- the per-project default dashboard (R-DB-7)
  global_filters  jsonb NOT NULL DEFAULT '{}'::jsonb,  -- R-DB-4
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX dashboards_project_idx ON dashboards (project_id);
CREATE UNIQUE INDEX dashboards_default_uq ON dashboards (project_id) WHERE is_default;

CREATE TABLE dashboard_widgets (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dashboard_id   uuid NOT NULL REFERENCES dashboards (id) ON DELETE CASCADE,
  type           text NOT NULL,
  title          jsonb,
  indicator_id   uuid REFERENCES indicators (id) ON DELETE SET NULL,
  indicator_ids  uuid[] NOT NULL DEFAULT '{}',
  config         jsonb NOT NULL DEFAULT '{}'::jsonb,
  filters        jsonb NOT NULL DEFAULT '{}'::jsonb,   -- widget-level filters override the global ones (R-DB-4)
  position       jsonb NOT NULL DEFAULT '{"x":0,"y":0,"w":4,"h":3}'::jsonb,
  sort_order     integer NOT NULL DEFAULT 0,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dashboard_widgets_type_chk CHECK (type IN ('kpi', 'timeseries', 'bar', 'stacked_bar', 'donut', 'gauge', 'table', 'map', 'text'))
);
CREATE INDEX dashboard_widgets_dashboard_idx ON dashboard_widgets (dashboard_id, sort_order);
