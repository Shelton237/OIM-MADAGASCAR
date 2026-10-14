-- Reverts 0077. Messages that only the gateway can carry (other sources, channels or external recipients) are dropped;
-- alert e-mails still pending go back to alert_notifications.

DROP TRIGGER IF EXISTS alert_notifications_no_write ON alert_notifications;
DROP FUNCTION IF EXISTS alert_notifications_read_only();

UPDATE alert_notifications n SET status = 'pending', attempts = o.attempts, last_error = o.last_error, next_attempt_at = o.next_attempt_at
FROM notification_outbox o
WHERE o.dedupe_key = 'legacy-alert-notification:' || n.id AND n.status = 'migrated' AND o.status IN ('pending', 'sending');
UPDATE alert_notifications n SET status = 'failed', last_error = o.last_error
FROM notification_outbox o
WHERE o.dedupe_key = 'legacy-alert-notification:' || n.id AND n.status = 'migrated' AND o.status IN ('failed', 'cancelled');
UPDATE alert_notifications SET status = 'sent' WHERE status = 'migrated';
ALTER TABLE alert_notifications DROP CONSTRAINT alert_notifications_status_chk;
ALTER TABLE alert_notifications ADD CONSTRAINT alert_notifications_status_chk CHECK (status IN ('pending', 'sent', 'failed'));

ALTER TABLE alerts DROP COLUMN IF EXISTS escalated_at;

DROP TABLE IF EXISTS notification_ack_tokens;
DROP TABLE IF EXISTS notification_deliveries;

DELETE FROM notification_outbox
WHERE source <> 'workflow' OR user_id IS NULL OR channel <> 'email'
   OR event NOT IN ('dataset_awaiting_review', 'comment_added', 'dataset_validated', 'dataset_rejected');
UPDATE notification_outbox SET status = 'pending' WHERE status = 'sending';
UPDATE notification_outbox SET status = 'failed' WHERE status = 'cancelled';

DROP INDEX IF EXISTS notification_outbox_lease_idx;
DROP INDEX IF EXISTS notification_outbox_usage_idx;
DROP INDEX IF EXISTS notification_outbox_alert_idx;
DROP INDEX IF EXISTS notification_outbox_provider_idx;
DROP INDEX IF EXISTS notification_outbox_created_idx;
ALTER TABLE notification_outbox DROP CONSTRAINT notification_outbox_recipient_chk;
ALTER TABLE notification_outbox DROP CONSTRAINT notification_outbox_event_chk;
ALTER TABLE notification_outbox DROP CONSTRAINT notification_outbox_channel_chk;
ALTER TABLE notification_outbox DROP CONSTRAINT notification_outbox_digest_chk;
ALTER TABLE notification_outbox DROP CONSTRAINT notification_outbox_priority_chk;
ALTER TABLE notification_outbox DROP CONSTRAINT notification_outbox_source_chk;
ALTER TABLE notification_outbox DROP CONSTRAINT notification_outbox_status_chk;
ALTER TABLE notification_outbox DROP CONSTRAINT notification_outbox_dedupe_uq;
ALTER TABLE notification_outbox
  DROP COLUMN source,
  DROP COLUMN priority,
  DROP COLUMN dedupe_key,
  DROP COLUMN recipient_contact,
  DROP COLUMN alert_id,
  DROP COLUMN channel_id,
  DROP COLUMN digest,
  DROP COLUMN fallback_of,
  DROP COLUMN lease_until,
  DROP COLUMN provider_message_id,
  DROP COLUMN provider_status,
  DROP COLUMN cost_units;
ALTER TABLE notification_outbox ALTER COLUMN user_id SET NOT NULL;
ALTER TABLE notification_outbox ADD CONSTRAINT notification_outbox_status_chk CHECK (status IN ('pending', 'sent', 'failed'));
ALTER TABLE notification_outbox ADD CONSTRAINT notification_outbox_event_chk CHECK (event IN ('dataset_awaiting_review', 'comment_added', 'dataset_validated', 'dataset_rejected'));
ALTER TABLE notification_outbox ADD CONSTRAINT notification_outbox_channel_chk CHECK (channel IN ('email'));

DELETE FROM notification_preferences
WHERE channel <> 'email' OR event NOT IN ('dataset_awaiting_review', 'comment_added', 'dataset_validated', 'dataset_rejected');
ALTER TABLE notification_preferences DROP CONSTRAINT notification_pref_digest_chk;
ALTER TABLE notification_preferences DROP CONSTRAINT notification_pref_channel_chk;
ALTER TABLE notification_preferences DROP CONSTRAINT notification_pref_event_chk;
ALTER TABLE notification_preferences DROP COLUMN digest;
ALTER TABLE notification_preferences ADD CONSTRAINT notification_pref_event_chk CHECK (event IN ('dataset_awaiting_review', 'comment_added', 'dataset_validated', 'dataset_rejected'));
ALTER TABLE notification_preferences ADD CONSTRAINT notification_pref_channel_chk CHECK (channel IN ('email'));

DROP TABLE IF EXISTS user_contacts;
DROP TABLE IF EXISTS notification_settings;
DROP TABLE IF EXISTS notification_channels;
