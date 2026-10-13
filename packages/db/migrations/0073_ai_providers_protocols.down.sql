-- Reverts 0073. Providers configured as Azure OpenAI or Anthropic keep their protocol value; the previous code
-- ignores it and speaks the OpenAI-compatible format, so reconfigure them after a rollback.
ALTER TABLE ai_payload_logs DROP COLUMN IF EXISTS latency_ms;
ALTER TABLE ai_payload_logs DROP COLUMN IF EXISTS attempts;
ALTER TABLE ai_payload_logs DROP COLUMN IF EXISTS output_tokens;
ALTER TABLE ai_payload_logs DROP COLUMN IF EXISTS input_tokens;
ALTER TABLE ai_payload_logs DROP COLUMN IF EXISTS system_prompt;
ALTER TABLE ai_payload_logs DROP COLUMN IF EXISTS protocol;

ALTER TABLE report_ai_drafts DROP COLUMN IF EXISTS checks;

ALTER TABLE project_report_settings DROP COLUMN IF EXISTS ai_context;

ALTER TABLE ai_providers DROP CONSTRAINT IF EXISTS ai_providers_protocol_chk;
UPDATE ai_providers SET protocol = 'chat_completions' WHERE protocol = 'openai_chat';
ALTER TABLE ai_providers ALTER COLUMN protocol SET DEFAULT 'chat_completions';
ALTER TABLE ai_providers DROP CONSTRAINT IF EXISTS ai_providers_temperature_chk;
ALTER TABLE ai_providers DROP CONSTRAINT IF EXISTS ai_providers_max_output_tokens_chk;
ALTER TABLE ai_providers DROP COLUMN IF EXISTS temperature;
ALTER TABLE ai_providers DROP COLUMN IF EXISTS max_output_tokens;
ALTER TABLE ai_providers DROP COLUMN IF EXISTS api_version;
