-- Datasets (lots) and their link to submissions (SRS 5.2, 6.2). Country dimension on every table.

CREATE TABLE datasets (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  country_id       uuid NOT NULL REFERENCES countries (id),
  project_id       uuid NOT NULL REFERENCES projects (id),
  code             text NOT NULL,                  -- batch identifier shown to users, unique per project
  name             text NOT NULL,
  period_label     text,
  period_start     date,
  period_end       date,
  state            text NOT NULL DEFAULT 'ingested',
  state_changed_at timestamptz NOT NULL DEFAULT now(),
  -- Optimistic concurrency token, incremented on every state change.
  version          integer NOT NULL DEFAULT 1,
  note             text,
  last_action      text,
  last_action_at   timestamptz,
  last_action_by   uuid REFERENCES users (id) ON DELETE SET NULL,
  created_by       uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT datasets_state_chk CHECK (state IN ('ingested', 'provisional', 'under_review', 'validated', 'published', 'rejected')),
  CONSTRAINT datasets_period_chk CHECK (period_start IS NULL OR period_end IS NULL OR period_end >= period_start)
);
CREATE UNIQUE INDEX datasets_project_code_uq ON datasets (project_id, code);
CREATE INDEX datasets_project_state_idx ON datasets (project_id, state);
CREATE INDEX datasets_country_idx ON datasets (country_id);

-- A submission belongs to at most one dataset. submission_id has NO foreign key yet: the submissions table
-- (backend-ingestion, migrations 0020-0039) did not exist when this was written. Add the key once it does.
CREATE TABLE dataset_submissions (
  dataset_id     uuid NOT NULL REFERENCES datasets (id) ON DELETE RESTRICT,
  submission_id  uuid NOT NULL,
  added_at       timestamptz NOT NULL DEFAULT now(),
  added_by       uuid REFERENCES users (id) ON DELETE SET NULL,
  PRIMARY KEY (dataset_id, submission_id)
);
CREATE UNIQUE INDEX dataset_submissions_submission_uq ON dataset_submissions (submission_id);
