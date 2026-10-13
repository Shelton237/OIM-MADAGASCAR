import type { AiProtocol } from "@mdp/shared";
import { createAnthropicClient } from "./protocols/anthropic";
import { createOpenAiChatClient } from "./protocols/openai-chat";
import { AiProviderError, defaultTransportDeps, type TransportDeps } from "./transport";

export * from "./transport";

/**
 * Provider-agnostic AI completion (R-RP-6, ADR-0018). One interface, one adapter per wire format
 * (`protocols/openai-chat.ts` for OpenAI-compatible servers and Azure OpenAI, `protocols/anthropic.ts` for Claude).
 * The shared transport (`transport.ts`) handles timeouts, retries and error mapping; adapters only build URLs, headers and
 * bodies and read answers. The API key is only ever placed in a request header; it is scrubbed from every error.
 */

export interface AiCallConfig {
  protocol: AiProtocol;
  endpoint: string;
  /** Model name, or Azure OpenAI deployment name. */
  model: string;
  apiKey: string | null;
  /** Azure OpenAI deployment-style URLs only. */
  apiVersion: string | null;
  /** Per attempt. */
  timeoutSeconds: number;
  maxOutputTokens: number;
  temperature: number;
}

export interface AiCompletionRequest extends AiCallConfig {
  /** System instructions (prompt.ts). */
  system: string;
  /** User message: the JSON payload, data only. */
  user: string;
  /** Keys of the expected answer object; each becomes a required string property of the answer schema. */
  sectionKeys: string[];
}

export interface AiUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface AiCompletion {
  text: string;
  usage: AiUsage | null;
  /** Model reported by the provider (falls back to the configured one). */
  model: string;
  /** HTTP attempts made, retries and compatibility fallbacks included. */
  attempts: number;
  /** True when the provider honoured the JSON schema (structured output). */
  structured: boolean;
}

export interface AiClient {
  complete(req: AiCompletionRequest): Promise<AiCompletion>;
}

function stripFences(answer: string): string {
  return answer.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
}

/** Strict reading of a structured answer: a JSON object holding every requested key as a string. Empty texts are dropped. */
export function parseStructuredDrafts(answer: string, keys: string[]): Record<string, string> {
  let obj: unknown;
  try {
    obj = JSON.parse(stripFences(answer));
  } catch {
    throw new AiProviderError("invalid_answer", "The answer is not the expected JSON object");
  }
  if (obj === null || typeof obj !== "object" || Array.isArray(obj)) throw new AiProviderError("invalid_answer", "The answer is not a JSON object");
  const rec = obj as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const k of keys) {
    const v = rec[k];
    if (typeof v !== "string") throw new AiProviderError("invalid_answer", `The answer has no text for section ${k}`);
    if (v.trim()) out[k] = v.trim();
  }
  return out;
}

/** Lenient reading, used only when the provider could not apply the schema: tolerates code fences and, for one section, plain text. */
export function parseDrafts(answer: string, keys: string[]): Record<string, string> {
  const cleaned = stripFences(answer);
  try {
    const obj = JSON.parse(cleaned) as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const k of keys) if (typeof obj[k] === "string" && (obj[k] as string).trim()) out[k] = (obj[k] as string).trim();
    if (Object.keys(out).length) return out;
  } catch {
    /* not JSON */
  }
  if (keys.length === 1 && cleaned) return { [keys[0] as string]: cleaned };
  return {};
}

// ------------------------------------------------------------------------------------------------ factory

/** Client for a protocol. `deps` is for tests (fake fetch, no real waiting). */
export function createAiClient(protocol: AiProtocol, deps: Partial<TransportDeps> = {}): AiClient {
  const d: TransportDeps = { ...defaultTransportDeps(), ...deps };
  switch (protocol) {
    case "openai_chat":
      return createOpenAiChatClient(d, "openai");
    case "azure_openai":
      return createOpenAiChatClient(d, "azure");
    case "anthropic":
      return createAnthropicClient(d);
  }
}

/** Client that picks the adapter from each request's protocol. */
export function createRoutingAiClient(deps: Partial<TransportDeps> = {}): AiClient {
  return { complete: (req) => createAiClient(req.protocol, deps).complete(req) };
}
