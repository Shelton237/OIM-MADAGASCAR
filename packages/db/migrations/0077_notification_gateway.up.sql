-- Notification gateway (ADR-0021): one outbox for workflow, alert, ingestion, report and system messages; channel
-- configuration per country (Teams, webhook, SMS, WhatsApp); verified phone contacts with consent; provider delivery
-- statuses; single-use acknowledgement links; escalation of unacknowledged critical alerts.

-- ---------------------------------------------------------------- channel configuration (console)

CREATE TABLE notification_channels (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  country_id         uuid NOT NULL REFERENCES countries (id),
  channel            text NOT NULL,
  provider           text NOT NULL,
  name               text NOT NULL,
  enabled            boolean NOT NULL DEFAULT false,
  settings           jsonb NOT NULL DEFAULT '{}'::jsonb,        -- validated per provider in code; no secret here
  secret_encrypted   text,                                      -- AES-256-GCM of a JSON map { name: value }
  secret_hints       jsonb NOT NULL DEFAULT '{}'::jsonb,        -- { name: last characters or "" }
  monthly_cap_units  numeric(14, 2),                            -- NULL: no cap
  quiet_hours        jsonb,                                     -- { start: "21:00", end: "07:00", tz }
  created_by         uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_by         uuid REFERENCES users (id) ON DELETE SET NULL,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notification_channels_channel_chk CHECK (channel IN ('teams', 'webhook', 'sms', 'whatsapp')),
  CONSTRAINT notification_channels_provider_chk CHECK (
    (channel = 'teams' AND provider = 'teams_workflow') OR (channel = 'webhook' AND provider = 'webhook_hmac')
    OR (channel = 'sms' AND provider IN ('twilio', 'http_json')) OR (channel = 'whatsapp' AND provider = 'meta_cloud')),
  CONSTRAINT notification_channels_cap_chk CHECK (monthly_cap_units IS NULL OR monthly_cap_units >= 0),
  CONSTRAINT notification_channels_name_uq UNIQUE (country_id, channel, name)
);
-- One active provider per personal channel and country; Teams and webhooks may have several destinations.
CREATE UNIQUE INDEX notification_channels_active_uq ON notification_channels (country_id, channel)
  WHERE enabled AND channel IN ('sms', 'whatsapp');

CREATE TABLE notification_settings (
  country_id          uuid PRIMARY KEY REFERENCES countries (id),
  escalation_minutes  integer,
  digest_hour         integer NOT NULL DEFAULT 7,
  timezone            text NOT NULL DEFAULT 'Indian/Antananarivo',
  updated_by          uuid REFERENCES users (id) ON DELETE SET NULL,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notification_settings_escalation_chk CHECK (escalation_minutes IS NULL OR escalation_minutes BETWEEN 5 AND 10080),
  CONSTRAINT notification_settings_digest_chk CHECK (digest_hour BETWEEN 0 AND 23)
);

-- ---------------------------------------------------------------- personal contacts (R-NF-15: personal data)

-- Phone numbers are encrypted at rest; screens get a hint only. Revoking erases the number and keeps the dates
-- (proof of consent and of its withdrawal); deleting removes the row.
CREATE TABLE user_contacts (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  channel            text NOT NULL,
  address_encrypted  text,
  address_hint       text,
  verified_at        timestamptz,
  consent_at         timestamptz,
  consent_source     text,
  revoked_at         timestamptz,
  code_hash          text,
  code_expires_at    timestamptz,
  code_attempts      integer NOT NULL DEFAULT 0,
  code_sent_at       timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_contacts_channel_chk CHECK (channel IN ('sms', 'whatsapp')),
  CONSTRAINT user_contacts_address_chk CHECK (revoked_at IS NOT NULL OR (address_encrypted IS NOT NULL AND consent_at IS NOT NULL)),
  CONSTRAINT user_contacts_user_channel_uq UNIQUE (user_id, channel)
);

-- ---------------------------------------------------------------- preferences: event x channel, digest

ALTER TABLE notification_preferences DROP CONSTRAINT notification_pref_event_chk;
ALTER TABLE notification_preferences DROP CONSTRAINT notification_pref_channel_chk;
ALTER TABLE notification_preferences ADD COLUMN digest text NOT NULL DEFAULT 'immediate';
ALTER TABLE notification_preferences ADD CONSTRAINT notification_pref_event_chk CHECK (event IN (
  'dataset_awaiting_review', 'comment_added', 'dataset_validated', 'dataset_rejected',
  'alert_raised', 'alert_repeated', 'alert_escalated', 'ingestion_failure', 'report_ready'));
ALTER TABLE notification_preferences ADD CONSTRAINT notification_pref_channel_chk CHECK (channel IN ('email', 'sms', 'whatsapp'));
ALTER TABLE notification_preferences ADD CONSTRAINT notification_pref_digest_chk CHECK (digest IN ('immediate', 'hourly', 'daily'));

-- ---------------------------------------------------------------- the single outbox

ALTER TABLE notification_outbox DROP CONSTRAINT notification_outbox_status_chk;
ALTER TABLE notification_outbox DROP CONSTRAINT notification_outbox_event_chk;
ALTER TABLE notification_outbox DROP CONSTRAINT notification_outbox_channel_chk;
ALTER TABLE notification_outbox ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE notification_outbox
  ADD COLUMN source               text NOT NULL DEFAULT 'workflow',
  ADD COLUMN priority             text NOT NULL DEFAULT 'normal',
  ADD COLUMN dedupe_key           text,
  ADD COLUMN recipient_contact    jsonb,          -- external recipient: { kind: "email", address } or { kind: "channel" }
  ADD COLUMN alert_id             uuid REFERENCES alerts (id) ON DELETE SET NULL,
  ADD COLUMN channel_id           uuid REFERENCES notification_channels (id) ON DELETE SET NULL,
  ADD COLUMN digest               text,
  ADD COLUMN fallback_of          bigint REFERENCES notification_outbox (id) ON DELETE SET NULL,
  ADD COLUMN lease_until          timestamptz,
  ADD COLUMN provider_message_id  text,
  ADD COLUMN provider_status      text,
  ADD COLUMN cost_units           numeric(12, 4);
ALTER TABLE notification_outbox ADD CONSTRAINT notification_outbox_dedupe_uq UNIQUE (dedupe_key);
ALTER TABLE notification_outbox ADD CONSTRAINT notification_outbox_status_chk CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'cancelled'));
ALTER TABLE notification_outbox ADD CONSTRAINT notification_outbox_source_chk CHECK (source IN ('workflow', 'alert', 'ingestion', 'report', 'system'));
ALTER TABLE notification_outbox ADD CONSTRAINT notification_outbox_priority_chk CHECK (priority IN ('normal', 'critical'));
ALTER TABLE notification_outbox ADD CONSTRAINT notification_outbox_digest_chk CHECK (digest IS NULL OR digest IN ('hourly', 'daily'));
-- Channel and event lists are validated in code (@mdp/shared GATEWAY_CHANNELS / GATEWAY_EVENTS); only the format here.
ALTER TABLE notification_outbox ADD CONSTRAINT notification_outbox_channel_chk CHECK (channel ~ '^[a-z_]{2,32}$');
ALTER TABLE notification_outbox ADD CONSTRAINT notification_outbox_event_chk CHECK (event ~ '^[a-z_]{2,64}$');
ALTER TABLE notification_outbox ADD CONSTRAINT notification_outbox_recipient_chk CHECK (user_id IS NOT NULL OR recipient_contact IS NOT NULL);
CREATE INDEX notification_outbox_lease_idx ON notification_outbox (lease_until) WHERE status = 'sending';
CREATE INDEX notification_outbox_usage_idx ON notification_outbox (channel_id, sent_at) WHERE status = 'sent';
CREATE INDEX notification_outbox_alert_idx ON notification_outbox (alert_id) WHERE alert_id IS NOT NULL;
CREATE INDEX notification_outbox_provider_idx ON notification_outbox (provider_message_id) WHERE provider_message_id IS NOT NULL;
CREATE INDEX notification_outbox_created_idx ON notification_outbox (country_id, created_at DESC);

-- Provider callbacks (WhatsApp statuses, Twilio status callbacks). No message body, no phone number.
CREATE TABLE notification_deliveries (
  id                   bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  outbox_id            bigint NOT NULL REFERENCES notification_outbox (id) ON DELETE CASCADE,
  channel              text NOT NULL,
  provider             text NOT NULL,
  provider_message_id  text NOT NULL,
  status               text NOT NULL,
  error_code           text,
  occurred_at          timestamptz,
  received_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notification_deliveries_outbox_idx ON notification_deliveries (outbox_id, received_at);

-- Single-use acknowledgement links (/a/<token>). Only the SHA-256 of the token is stored.
CREATE TABLE notification_ack_tokens (
  token_hash  text PRIMARY KEY,
  alert_id    uuid NOT NULL REFERENCES alerts (id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  outbox_id   bigint REFERENCES notification_outbox (id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz
);
CREATE INDEX notification_ack_tokens_alert_idx ON notification_ack_tokens (alert_id);

-- Escalation of unacknowledged critical alerts (one per alert).
ALTER TABLE alerts ADD COLUMN escalated_at timestamptz;

-- ---------------------------------------------------------------- alert_notifications becomes history

-- Pending e-mail rows move to the gateway; the table is kept read-only for the history of earlier deliveries.
INSERT INTO notification_outbox (country_id, project_id, user_id, channel, event, payload, status, attempts, last_error,
                                 next_attempt_at, created_at, source, priority, dedupe_key, recipient_contact, alert_id)
SELECT p.country_id, n.project_id, NULL, 'email', CASE n.kind WHEN 'repeated' THEN 'alert_repeated' ELSE 'alert_raised' END,
       n.payload, 'pending', n.attempts, n.last_error, n.next_attempt_at, n.created_at, 'alert',
       CASE WHEN n.payload ->> 'severity' = 'critical' THEN 'critical' ELSE 'normal' END,
       'legacy-alert-notification:' || n.id, jsonb_build_object('kind', 'email', 'address', n.address), n.alert_id
FROM alert_notifications n JOIN projects p ON p.id = n.project_id
WHERE n.status = 'pending' AND n.channel = 'email';

ALTER TABLE alert_notifications DROP CONSTRAINT alert_notifications_status_chk;
ALTER TABLE alert_notifications ADD CONSTRAINT alert_notifications_status_chk CHECK (status IN ('pending', 'sent', 'failed', 'migrated'));
UPDATE alert_notifications SET status = 'migrated' WHERE status = 'pending' AND channel = 'email';
UPDATE alert_notifications SET status = 'failed', last_error = 'channel not supported (migration 0077)' WHERE status = 'pending';

CREATE FUNCTION alert_notifications_read_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'alert_notifications is read-only since 0077: use notification_outbox (% rejected)', TG_OP USING ERRCODE = 'restrict_violation';
END;
$$;
-- DELETE stays possible: rows follow their alert (ON DELETE CASCADE).
CREATE TRIGGER alert_notifications_no_write BEFORE INSERT OR UPDATE ON alert_notifications
  FOR EACH ROW EXECUTE FUNCTION alert_notifications_read_only();
