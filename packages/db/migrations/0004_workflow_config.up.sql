-- Per-project workflow configuration (R-VW-3, R-VW-4). A project without a row uses the defaults of
-- packages/shared (SRS 6.2 transitions, exportable = validated and published).

CREATE TABLE workflow_configs (
  project_id             uuid PRIMARY KEY REFERENCES projects (id) ON DELETE CASCADE,
  country_id             uuid NOT NULL REFERENCES countries (id),
  transitions            jsonb NOT NULL,           -- [{ from, to, roles[], requireReason }]
  exportable_states      jsonb NOT NULL,           -- ["validated", "published"]
  block_on_open_threads  boolean NOT NULL DEFAULT false,
  updated_by             uuid REFERENCES users (id) ON DELETE SET NULL,
  updated_at             timestamptz NOT NULL DEFAULT now()
);
