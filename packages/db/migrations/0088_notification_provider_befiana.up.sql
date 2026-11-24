-- BEFIANA as an SMS provider of the notification gateway (decision of 24 Nov. 2026: SMS alerts of the OIM
-- demonstration go through the Malagasy aggregator already used by ADS 360). Owner: workflow-reports.
-- Widening a CHECK is "expand" safe: the running version only writes the former providers, which stay accepted; a
-- rollback of the code leaves a befiana channel unused (no adapter claims it) without violating anything.
ALTER TABLE notification_channels DROP CONSTRAINT IF EXISTS notification_channels_provider_chk;
ALTER TABLE notification_channels ADD CONSTRAINT notification_channels_provider_chk CHECK (
  (channel = 'teams' AND provider = 'teams_workflow') OR (channel = 'webhook' AND provider = 'webhook_hmac')
  OR (channel = 'sms' AND provider IN ('twilio', 'http_json', 'befiana')) OR (channel = 'whatsapp' AND provider = 'meta_cloud'));
