-- Reverts 0082. The former CHECK constraints come back as NOT VALID so that memberships, batches, aggregates and
-- preferences already holding the new values are kept (nothing is deleted); validate them once those rows have been
-- handled by hand: ALTER TABLE ... VALIDATE CONSTRAINT ...
-- The workflow rows the up migration inserted for projects without configuration (historical defaults, never saved by a
-- user) are removed; rows saved by a user are kept.

DELETE FROM workflow_configs
WHERE levels = 2 AND updated_by IS NULL AND block_on_open_threads = false
  AND exportable_states = '["validated","published"]'::jsonb
  AND transitions = '[
    {"from":"ingested","to":"provisional","roles":["country_analyst"],"requireReason":false},
    {"from":"provisional","to":"under_review","roles":["country_analyst"],"requireReason":false},
    {"from":"under_review","to":"validated","roles":["hq_reviewer"],"requireReason":false},
    {"from":"under_review","to":"rejected","roles":["hq_reviewer"],"requireReason":true},
    {"from":"rejected","to":"provisional","roles":["country_analyst"],"requireReason":false},
    {"from":"validated","to":"published","roles":["project_manager"],"requireReason":false},
    {"from":"validated","to":"under_review","roles":["country_analyst","hq_reviewer","project_manager"],"requireReason":true},
    {"from":"published","to":"under_review","roles":["country_analyst","hq_reviewer","project_manager"],"requireReason":true}
  ]'::jsonb;

ALTER TABLE workflow_configs DROP CONSTRAINT IF EXISTS workflow_configs_regional_mode_chk;
ALTER TABLE workflow_configs DROP CONSTRAINT IF EXISTS workflow_configs_levels_chk;
ALTER TABLE workflow_configs DROP COLUMN IF EXISTS reports_require_validated;
ALTER TABLE workflow_configs DROP COLUMN IF EXISTS regional_mode;
ALTER TABLE workflow_configs DROP COLUMN IF EXISTS four_eyes;
ALTER TABLE workflow_configs DROP COLUMN IF EXISTS levels;

ALTER TABLE notification_preferences DROP CONSTRAINT IF EXISTS notification_pref_event_chk;
ALTER TABLE notification_preferences ADD CONSTRAINT notification_pref_event_chk CHECK (event IN (
  'dataset_awaiting_review', 'comment_added', 'dataset_validated', 'dataset_rejected', 'dataset_changed_after_validation',
  'alert_raised', 'alert_repeated', 'alert_escalated', 'ingestion_failure', 'report_ready')) NOT VALID;

ALTER TABLE indicator_aggregates DROP CONSTRAINT IF EXISTS indicator_aggregates_state_chk;
ALTER TABLE indicator_aggregates ADD CONSTRAINT indicator_aggregates_state_chk
  CHECK (state IN ('ingested', 'provisional', 'under_review', 'validated', 'published')) NOT VALID;

ALTER TABLE analytics_feed_observations DROP CONSTRAINT IF EXISTS analytics_feed_obs_state_chk;
ALTER TABLE analytics_feed_observations ADD CONSTRAINT analytics_feed_obs_state_chk
  CHECK (state IN ('ingested', 'provisional', 'under_review', 'validated', 'published', 'rejected')) NOT VALID;

ALTER TABLE datasets DROP CONSTRAINT IF EXISTS datasets_state_chk;
ALTER TABLE datasets ADD CONSTRAINT datasets_state_chk
  CHECK (state IN ('ingested', 'provisional', 'under_review', 'validated', 'published', 'rejected')) NOT VALID;

ALTER TABLE memberships DROP CONSTRAINT IF EXISTS memberships_role_chk;
ALTER TABLE memberships ADD CONSTRAINT memberships_role_chk
  CHECK (role IN ('country_analyst', 'hq_reviewer', 'project_manager', 'administrator')) NOT VALID;
