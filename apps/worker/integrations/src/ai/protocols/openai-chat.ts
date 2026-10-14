import type { AiClient, AiCompletionRequest } from "../client";
import { AiProviderError, answerSchema, baseUrl, httpError, postJson, providerMessage, type TransportDeps } from "../transport";

/**
 * Chat completions wire format, shared by OpenAI-compatible servers (`Authorization: Bearer`) and Azure OpenAI
 * (`api-key` header, deployment or v1 URLs). Structured output is requested with a strict JSON schema; servers that do
 * not support a parameter answer 400 and the request is sent again once without it (response_format, then
 * max_tokens renamed max_completion_tokens for reasoning deployments, then temperature).
 */

export type ChatFlavour = "openai" | "azure";

/** `${endpoint}/chat/completions` unless the endpoint already ends with it. */
export function openAiChatUrl(endpoint: string): URL {
  const { url, path } = baseUrl(endpoint);
  url.pathname = path.endsWith("/chat/completions") ? path : `${path}/chat/completions`;
  return url;
}

/**
 * Azure OpenAI. With `apiVersion`: `${resource}/openai/deployments/${deployment}/chat/completions?api-version=...`;
 * without: the v1 API `${resource}/openai/v1/chat/completions` (deployment in the body). An endpoint that already ends
 * with `/openai` or `/openai/v1` is not doubled; a full chat/completions URL is used as given.
 */
export function azureChatUrl(endpoint: string, deployment: string, apiVersion: string | null): URL {
  const { url, path } = baseUrl(endpoint);
  if (path.endsWith("/chat/completions")) {
    if (apiVersion && !url.searchParams.has("api-version")) url.searchParams.set("api-version", apiVersion);
    return url;
  }
  const root = path.replace(/\/openai(\/v1)?$/, "");
  if (apiVersion) {
    url.pathname = `${root}/openai/deployments/${encodeURIComponent(deployment)}/chat/completions`;
    url.searchParams.set("api-version", apiVersion);
  } else {
    url.pathname = `${root}/openai/v1/chat/completions`;
  }
  return url;
}

export function chatHeaders(flavour: ChatFlavour, apiKey: string | null): Record<string, string> {
  if (!apiKey) return {};
  return flavour === "azure" ? { "api-key": apiKey } : { authorization: `Bearer ${apiKey}` };
}

export function chatBody(req: AiCompletionRequest): Record<string, unknown> {
  return {
    model: req.model,
    temperature: req.temperature,
    max_tokens: req.maxOutputTokens,
    messages: [
      { role: "system", content: req.system },
      { role: "user", content: req.user },
    ],
    response_format: { type: "json_schema", json_schema: { name: "report_sections", strict: true, schema: answerSchema(req.sectionKeys) } },
  };
}

/** Removes or renames the parameter a 400 answer complains about; false when there is nothing left to adapt. */
export function adaptChatBody(body: Record<string, unknown>, message: string): boolean {
  if ("response_format" in body && /response_format|json_schema|structured/i.test(message)) {
    delete body.response_format;
    return true;
  }
  if ("max_tokens" in body && /max_tokens/i.test(message)) {
    body.max_completion_tokens = body.max_tokens;
    delete body.max_tokens;
    return true;
  }
  if ("temperature" in body && /temperature/i.test(message)) {
    delete body.temperature;
    return true;
  }
  return false;
}

type ChatAnswer = {
  model?: unknown;
  choices?: { finish_reason?: unknown; message?: { content?: unknown; refusal?: unknown } }[];
  usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
};

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((p) => (p && typeof p === "object" && (p as { type?: unknown }).type === "text" && typeof (p as { text?: unknown }).text === "string" ? (p as { text: string }).text : ""))
      .join("");
  }
  return "";
}

export function createOpenAiChatClient(deps: TransportDeps, flavour: ChatFlavour): AiClient {
  return {
    async complete(req) {
      const url = flavour === "azure" ? azureChatUrl(req.endpoint, req.model, req.apiVersion) : openAiChatUrl(req.endpoint);
      const headers = chatHeaders(flavour, req.apiKey);
      const body = chatBody(req);
      const counter = { attempts: 0 };
      let answer = await postJson(deps, url, headers, body, { timeoutSeconds: req.timeoutSeconds, apiKey: req.apiKey, counter });
      for (let adapted = 0; answer.status === 400 && adapted < 3 && adaptChatBody(body, providerMessage(answer)); adapted++) {
        answer = await postJson(deps, url, headers, body, { timeoutSeconds: req.timeoutSeconds, apiKey: req.apiKey, counter });
      }
      if (answer.status < 200 || answer.status >= 300) throw httpError(answer, req.apiKey, counter.attempts);

      const b = (answer.body ?? {}) as ChatAnswer;
      const choice = b.choices?.[0];
      const message = choice?.message;
      if (typeof message?.refusal === "string" && message.refusal) throw new AiProviderError("provider_refused", "The model refused to answer", answer.status, counter.attempts);
      const text = textOf(message?.content);
      if (choice?.finish_reason === "length") {
        throw new AiProviderError("max_tokens", "The answer was cut at the output limit: raise the maximum output tokens", answer.status, counter.attempts);
      }
      if (choice?.finish_reason === "content_filter" && !text) throw new AiProviderError("provider_refused", "The provider's content filter blocked the answer", answer.status, counter.attempts);
      if (!text.trim()) throw new AiProviderError("empty_answer", "The provider returned no text", answer.status, counter.attempts);
      const pt = b.usage?.prompt_tokens;
      const ct = b.usage?.completion_tokens;
      return {
        text,
        usage: typeof pt === "number" && typeof ct === "number" ? { inputTokens: pt, outputTokens: ct } : null,
        model: typeof b.model === "string" && b.model ? b.model : req.model,
        attempts: counter.attempts,
        structured: "response_format" in body,
      };
    },
  };
}
