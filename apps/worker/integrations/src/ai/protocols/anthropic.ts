import { ANTHROPIC_DEFAULT_ENDPOINT } from "@mdp/shared";
import type { AiClient, AiCompletionRequest } from "../client";
import { AiProviderError, answerSchema, baseUrl, httpError, postJson, providerMessage, type TransportDeps } from "../transport";

/**
 * Anthropic Messages API (Claude). Headers `x-api-key` and `anthropic-version`; structured output through
 * `output_config.format` with a JSON schema (every object closed with additionalProperties false, no numeric or length
 * constraints, which the answer schema satisfies). A 400 about the output format or the temperature is retried once
 * without that parameter.
 */

export const ANTHROPIC_VERSION = "2023-06-01";

/** `${endpoint}/v1/messages`; an endpoint already ending with /v1 or /v1/messages is not doubled. */
export function anthropicUrl(endpoint: string | null | undefined): URL {
  const { url, path } = baseUrl(endpoint || ANTHROPIC_DEFAULT_ENDPOINT);
  url.pathname = path.endsWith("/v1/messages") ? path : path.endsWith("/v1") ? `${path}/messages` : `${path}/v1/messages`;
  return url;
}

export function anthropicHeaders(apiKey: string | null): Record<string, string> {
  return { "anthropic-version": ANTHROPIC_VERSION, ...(apiKey ? { "x-api-key": apiKey } : {}) };
}

export function anthropicBody(req: AiCompletionRequest): Record<string, unknown> {
  return {
    model: req.model,
    max_tokens: req.maxOutputTokens,
    temperature: req.temperature,
    system: req.system,
    messages: [{ role: "user", content: req.user }],
    output_config: { format: { type: "json_schema", schema: answerSchema(req.sectionKeys) } },
  };
}

export function adaptAnthropicBody(body: Record<string, unknown>, message: string): boolean {
  if ("output_config" in body && /output_config|json_schema|output format|structured/i.test(message)) {
    delete body.output_config;
    return true;
  }
  if ("temperature" in body && /temperature/i.test(message)) {
    delete body.temperature;
    return true;
  }
  return false;
}

type MessagesAnswer = {
  model?: unknown;
  stop_reason?: unknown;
  content?: { type?: unknown; text?: unknown }[];
  usage?: { input_tokens?: unknown; output_tokens?: unknown };
};

export function createAnthropicClient(deps: TransportDeps): AiClient {
  return {
    async complete(req) {
      const url = anthropicUrl(req.endpoint);
      const headers = anthropicHeaders(req.apiKey);
      const body = anthropicBody(req);
      const counter = { attempts: 0 };
      let answer = await postJson(deps, url, headers, body, { timeoutSeconds: req.timeoutSeconds, apiKey: req.apiKey, counter });
      for (let adapted = 0; answer.status === 400 && adapted < 2 && adaptAnthropicBody(body, providerMessage(answer)); adapted++) {
        answer = await postJson(deps, url, headers, body, { timeoutSeconds: req.timeoutSeconds, apiKey: req.apiKey, counter });
      }
      if (answer.status < 200 || answer.status >= 300) throw httpError(answer, req.apiKey, counter.attempts);

      const b = (answer.body ?? {}) as MessagesAnswer;
      if (b.stop_reason === "refusal") throw new AiProviderError("provider_refused", "The model refused to answer", answer.status, counter.attempts);
      if (b.stop_reason === "max_tokens") {
        throw new AiProviderError("max_tokens", "The answer was cut at the output limit: raise the maximum output tokens", answer.status, counter.attempts);
      }
      const text = (Array.isArray(b.content) ? b.content : [])
        .filter((c) => c && c.type === "text" && typeof c.text === "string")
        .map((c) => c.text as string)
        .join("");
      if (!text.trim()) throw new AiProviderError("empty_answer", "The provider returned no text", answer.status, counter.attempts);
      const it = b.usage?.input_tokens;
      const ot = b.usage?.output_tokens;
      return {
        text,
        usage: typeof it === "number" && typeof ot === "number" ? { inputTokens: it, outputTokens: ot } : null,
        model: typeof b.model === "string" && b.model ? b.model : req.model,
        attempts: counter.attempts,
        structured: "output_config" in body,
      };
    },
  };
}
