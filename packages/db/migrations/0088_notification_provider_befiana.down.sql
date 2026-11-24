-- Reverts 0088: the former constraint comes back as NOT VALID, so that a BEFIANA channel already stored is kept
-- (nothing is deleted) while no new one can be created. Validate it once such channels have been removed by hand:
-- ALTER TABLE notification_channels VALIDATE CONSTRAINT notification_channels_provider_chk;
ALTER TABLE notification_channels DROP CONSTRAINT IF EXISTS notification_channels_provider_chk;
ALTER TABLE notification_channels ADD CONSTRAINT notification_channels_provider_chk CHECK (
  (channel = 'teams' AND provider = 'teams_workflow') OR (channel = 'webhook' AND provider = 'webhook_hmac')
  OR (channel = 'sms' AND provider IN ('twilio', 'http_json')) OR (channel = 'whatsapp' AND provider = 'meta_cloud')) NOT VALID;
