-- AI providers: several wire formats (OpenAI-compatible, Azure OpenAI, Anthropic), generation limits, project
-- drafting context, number check of drafts and usage accounting (ADR-0018, docs/api/integrations.md "AI narrative").
-- Owner: workflow-reports (integrations area).

ALTER TABLE ai_providers ADD COLUMN api_version text;
ALTER TABLE ai_providers ADD COLUMN max_output_tokens integer NOT NULL DEFAULT 2000;
ALTER TABLE ai_providers ADD COLUMN temperature real NOT NULL DEFAULT 0.2;
ALTER TABLE ai_providers ADD CONSTRAINT ai_providers_max_output_tokens_chk CHECK (max_output_tokens BETWEEN 256 AND 16000);
ALTER TABLE ai_providers ADD CONSTRAINT ai_providers_temperature_chk CHECK (temperature >= 0 AND temperature <= 1);
-- "chat_completions" is renamed "openai_chat" (same wire format).
UPDATE ai_providers SET protocol = 'openai_chat' WHERE protocol = 'chat_completions';
ALTER TABLE ai_providers ALTER COLUMN protocol SET DEFAULT 'openai_chat';
ALTER TABLE ai_providers ADD CONSTRAINT ai_providers_protocol_chk CHECK (protocol IN ('openai_chat', 'azure_openai', 'anthropic'));

-- Context appended to the system prompt for a project: { fr?, en? } (audience, domain, tone, length).
ALTER TABLE project_report_settings ADD COLUMN ai_context jsonb;

-- Result of the number check of a draft: { unverifiedNumbers: [...] } (numbers absent from the payload sent).
ALTER TABLE report_ai_drafts ADD COLUMN checks jsonb;

-- Usage accounting of each call: protocol, tokens reported by the provider, attempts (retries) and duration.
ALTER TABLE ai_payload_logs ADD COLUMN protocol text;
ALTER TABLE ai_payload_logs ADD COLUMN system_prompt text;
ALTER TABLE ai_payload_logs ADD COLUMN input_tokens integer;
ALTER TABLE ai_payload_logs ADD COLUMN output_tokens integer;
ALTER TABLE ai_payload_logs ADD COLUMN attempts integer;
ALTER TABLE ai_payload_logs ADD COLUMN latency_ms integer;
