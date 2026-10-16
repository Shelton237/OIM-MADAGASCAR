-- Three-level validation circuit (ADR-0025). Owner: data-core.
-- Expand only: a new project role, a new dataset state, a new notification event (CHECK constraints widened, nothing
-- removed) and the per-project workflow options. The running version keeps writing the historical values, which stay
-- accepted; a rollback of the code never violates the old constraint logic.

-- ---------------------------------------------------------------- role: regional_reviewer
ALTER TABLE memberships DROP CONSTRAINT IF EXISTS memberships_role_chk;
ALTER TABLE memberships ADD CONSTRAINT memberships_role_chk
  CHECK (role IN ('country_analyst', 'hq_reviewer', 'regional_reviewer', 'project_manager', 'administrator'));

-- ---------------------------------------------------------------- state: regional_review
ALTER TABLE datasets DROP CONSTRAINT IF EXISTS datasets_state_chk;
ALTER TABLE datasets ADD CONSTRAINT datasets_state_chk
  CHECK (state IN ('ingested', 'provisional', 'under_review', 'regional_review', 'validated', 'published', 'rejected'));

-- The analytics tables copy the state of the batch (observations feed, pre-aggregates): they must accept it too.
ALTER TABLE analytics_feed_observations DROP CONSTRAINT IF EXISTS analytics_feed_obs_state_chk;
ALTER TABLE analytics_feed_observations ADD CONSTRAINT analytics_feed_obs_state_chk
  CHECK (state IN ('ingested', 'provisional', 'under_review', 'regional_review', 'validated', 'published', 'rejected'));

ALTER TABLE indicator_aggregates DROP CONSTRAINT IF EXISTS indicator_aggregates_state_chk;
ALTER TABLE indicator_aggregates ADD CONSTRAINT indicator_aggregates_state_chk
  CHECK (state IN ('ingested', 'provisional', 'under_review', 'regional_review', 'validated', 'published'));

-- ---------------------------------------------------------------- notification event: dataset_awaiting_regional_review
ALTER TABLE notification_preferences DROP CONSTRAINT IF EXISTS notification_pref_event_chk;
ALTER TABLE notification_preferences ADD CONSTRAINT notification_pref_event_chk CHECK (event IN (
  'dataset_awaiting_review', 'dataset_awaiting_regional_review', 'comment_added', 'dataset_validated', 'dataset_rejected',
  'dataset_changed_after_validation',
  'alert_raised', 'alert_repeated', 'alert_escalated', 'ingestion_failure', 'report_ready'));

-- ---------------------------------------------------------------- workflow options per project
ALTER TABLE workflow_configs ADD COLUMN IF NOT EXISTS levels smallint NOT NULL DEFAULT 3;
ALTER TABLE workflow_configs ADD COLUMN IF NOT EXISTS four_eyes boolean NOT NULL DEFAULT true;
ALTER TABLE workflow_configs ADD COLUMN IF NOT EXISTS regional_mode text NOT NULL DEFAULT 'in_platform';
ALTER TABLE workflow_configs ADD COLUMN IF NOT EXISTS reports_require_validated boolean NOT NULL DEFAULT true;
ALTER TABLE workflow_configs DROP CONSTRAINT IF EXISTS workflow_configs_levels_chk;
ALTER TABLE workflow_configs ADD CONSTRAINT workflow_configs_levels_chk CHECK (levels IN (2, 3));
ALTER TABLE workflow_configs DROP CONSTRAINT IF EXISTS workflow_configs_regional_mode_chk;
ALTER TABLE workflow_configs ADD CONSTRAINT workflow_configs_regional_mode_chk CHECK (regional_mode IN ('in_platform', 'external'));

-- Existing projects keep the two-level circuit they run today (their batches are not touched): the rows that exist get
-- levels = 2, and every project without a row receives one with the historical defaults (SRS 6.2 transitions, exportable
-- validated and published). New projects, created after this migration, start with the three-level defaults.
UPDATE workflow_configs SET levels = 2;

INSERT INTO workflow_configs (project_id, country_id, transitions, exportable_states, block_on_open_threads, levels)
SELECT p.id, p.country_id,
  '[
    {"from":"ingested","to":"provisional","roles":["country_analyst"],"requireReason":false},
    {"from":"provisional","to":"under_review","roles":["country_analyst"],"requireReason":false},
    {"from":"under_review","to":"validated","roles":["hq_reviewer"],"requireReason":false},
    {"from":"under_review","to":"rejected","roles":["hq_reviewer"],"requireReason":true},
    {"from":"rejected","to":"provisional","roles":["country_analyst"],"requireReason":false},
    {"from":"validated","to":"published","roles":["project_manager"],"requireReason":false},
    {"from":"validated","to":"under_review","roles":["country_analyst","hq_reviewer","project_manager"],"requireReason":true},
    {"from":"published","to":"under_review","roles":["country_analyst","hq_reviewer","project_manager"],"requireReason":true}
  ]'::jsonb,
  '["validated","published"]'::jsonb,
  false,
  2
FROM projects p
WHERE NOT EXISTS (SELECT 1 FROM workflow_configs w WHERE w.project_id = p.id);
