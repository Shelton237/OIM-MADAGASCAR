-- Indicator configuration (SRS 5.2, 1.3): a named computed measure defined over one or more forms.
-- The definition is data (JSON), validated by the zod schema in @mdp/shared; there is no indicator code.

CREATE TABLE indicators (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  country_id       uuid NOT NULL REFERENCES countries (id),
  project_id       uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  code             text NOT NULL,
  name             jsonb NOT NULL,                 -- { fr, en? }
  description      jsonb,
  unit             jsonb,
  form_key         text,                           -- NULL: every form of the project
  kind             text NOT NULL,
  definition       jsonb NOT NULL,
  classification   jsonb NOT NULL DEFAULT '{"method":"quantile","classes":6}'::jsonb,   -- map colour scale (R-MP-2)
  display          jsonb NOT NULL DEFAULT '{}'::jsonb,
  drilldown_fields text[] NOT NULL DEFAULT '{}',
  status           text NOT NULL DEFAULT 'active',
  -- Incremented when the definition or the form scope changes; the worker then rebuilds the aggregates.
  version          integer NOT NULL DEFAULT 1,
  rebuild_pending  boolean NOT NULL DEFAULT true,
  created_by       uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT indicators_kind_chk CHECK (kind IN ('count', 'sum', 'ratio', 'breakdown')),
  CONSTRAINT indicators_status_chk CHECK (status IN ('active', 'archived')),
  CONSTRAINT indicators_code_chk CHECK (code ~ '^[a-z][a-z0-9_]{1,62}$')
);
CREATE UNIQUE INDEX indicators_project_code_uq ON indicators (project_id, code);
CREATE INDEX indicators_project_status_idx ON indicators (project_id, status);
CREATE INDEX indicators_rebuild_idx ON indicators (project_id) WHERE rebuild_pending AND status = 'active';
