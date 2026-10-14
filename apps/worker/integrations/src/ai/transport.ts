import { OutboundRefusedError } from "@mdp/db";
import type { FetchLike } from "../urls";
import { assertOutboundUrl, guardedFetchFor } from "../urls";

/**
 * HTTP transport shared by the AI protocol adapters: per-attempt timeout, retries with backoff, error mapping and
 * key scrubbing. Nothing here knows a wire format.
 */

export type AiErrorCode =
  | "unauthorized"
  | "not_found"
  | "bad_request"
  | "rate_limited"
  | "provider_unavailable"
  | "timeout"
  | "network"
  | "provider_refused"
  | "max_tokens"
  | "empty_answer"
  | "invalid_answer";

/** Failure of a provider call. `message` is safe to store and show to administrators (no key, short). */
export class AiProviderError extends Error {
  constructor(
    readonly code: AiErrorCode,
    message: string,
    readonly status: number | null = null,
    public attempts = 1,
  ) {
    super(message);
    this.name = "AiProviderError";
  }
}

// ------------------------------------------------------------------------------------------------ answer schema

/** JSON schema of the answer: exactly the requested section keys, each a string, all required, nothing else. */
export function answerSchema(keys: string[]): Record<string, unknown> {
  return {
    type: "object",
    properties: Object.fromEntries(keys.map((k) => [k, { type: "string" }])),
    required: [...keys],
    additionalProperties: false,
  };
}

// ------------------------------------------------------------------------------------------------ transport

export interface TransportDeps {
  fetchImpl: FetchLike;
  sleep: (ms: number) => Promise<void>;
  random: () => number;
  now: () => number;
}

export const defaultTransportDeps = (): TransportDeps => ({
  // DNS check of the host (no private address) and no redirect followed (ADR-0022).
  fetchImpl: guardedFetchFor("AI endpoint"),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  random: Math.random,
  now: Date.now,
});

/** 529: Anthropic "overloaded". */
export const RETRYABLE_STATUSES: readonly number[] = [429, 500, 502, 503, 504, 529];
export const MAX_RETRIES = 2;
export const RETRY_AFTER_CAP_MS = 30_000;

/** `retry-after-ms`, then `retry-after` (seconds or HTTP date), capped at 30 s; null when absent or unreadable. */
export function retryAfterMs(headers: Headers, now: number): number | null {
  const ms = headers.get("retry-after-ms");
  if (ms && /^\d+(\.\d+)?$/.test(ms.trim())) return Math.min(RETRY_AFTER_CAP_MS, Math.ceil(Number(ms)));
  const raw = headers.get("retry-after")?.trim();
  if (!raw) return null;
  if (/^\d+(\.\d+)?$/.test(raw)) return Math.min(RETRY_AFTER_CAP_MS, Math.ceil(Number(raw) * 1000));
  const at = Date.parse(raw);
  if (Number.isNaN(at)) return null;
  return Math.min(RETRY_AFTER_CAP_MS, Math.max(0, at - now));
}

/** Exponential backoff with jitter: about 1 s, 2 s, 4 s... plus up to 0.5 s, capped at 30 s. */
export function backoffMs(retry: number, random: () => number): number {
  return Math.min(RETRY_AFTER_CAP_MS, 1000 * 2 ** (retry - 1) + Math.floor(random() * 500));
}

/** Replaces the key wherever it might appear and shortens the text. */
export function scrub(text: string, apiKey: string | null, max = 300): string {
  let out = text;
  if (apiKey && apiKey.length >= 4) out = out.split(apiKey).join("***");
  out = out.replace(/\s+/g, " ").trim();
  return out.length > max ? `${out.slice(0, max)}…` : out;
}

export interface HttpAnswer {
  status: number;
  body: unknown;
  text: string;
}

/**
 * POSTs JSON with a per-attempt timeout. Retries 429, 5xx (500, 502, 503, 504) and 529, timeouts and network failures
 * up to MAX_RETRIES times (backoff with jitter, `retry-after` honoured); answers any other status to the caller.
 * `attempts` is incremented for every request sent.
 */
export async function postJson(
  deps: TransportDeps,
  url: URL,
  headers: Record<string, string>,
  body: unknown,
  opts: { timeoutSeconds: number; apiKey: string | null; counter: { attempts: number } },
): Promise<HttpAnswer> {
  const target = assertOutboundUrl(url.toString(), "AI endpoint").toString();
  for (let retry = 0; ; retry++) {
    opts.counter.attempts++;
    let res: Response;
    try {
      res = await deps.fetchImpl(target, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json", ...headers },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(opts.timeoutSeconds * 1000),
        redirect: "manual",
      });
    } catch (err) {
      // Refused by the outbound guard (private address, DNS failure, redirect): permanent, never retried.
      if (err instanceof OutboundRefusedError) throw new AiProviderError("bad_request", scrub(err.message, opts.apiKey), null, opts.counter.attempts);
      const name = (err as { name?: string } | null)?.name;
      const timeout = name === "TimeoutError" || name === "AbortError";
      if (retry < MAX_RETRIES) {
        await deps.sleep(backoffMs(retry + 1, deps.random));
        continue;
      }
      throw new AiProviderError(
        timeout ? "timeout" : "network",
        timeout ? `No answer within ${opts.timeoutSeconds} s` : scrub(`Network error: ${(err as Error)?.message ?? "unknown"}`, opts.apiKey),
        null,
        opts.counter.attempts,
      );
    }
    if (res.status >= 300 && res.status < 400) {
      // The key must never follow a redirect to another host: the final URL has to be configured.
      await res.body?.cancel().catch(() => undefined);
      throw new AiProviderError("bad_request", `Provider answered with a redirect (HTTP ${res.status}): configure the final URL of the endpoint`, res.status, opts.counter.attempts);
    }
    if (RETRYABLE_STATUSES.includes(res.status) && retry < MAX_RETRIES) {
      const wait = retryAfterMs(res.headers, deps.now()) ?? backoffMs(retry + 1, deps.random);
      await res.body?.cancel().catch(() => undefined);
      await deps.sleep(wait);
      continue;
    }
    const text = await res.text().catch(() => "");
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    return { status: res.status, body: parsed, text };
  }
}

/** Maps a final non-2xx answer to an AiProviderError. */
export function httpError(answer: HttpAnswer, apiKey: string | null, attempts: number): AiProviderError {
  const s = answer.status;
  const code: AiErrorCode =
    s === 401 || s === 403 ? "unauthorized" : s === 404 ? "not_found" : s === 429 ? "rate_limited" : s >= 500 ? "provider_unavailable" : "bad_request";
  const detail = providerMessage(answer);
  return new AiProviderError(code, scrub(`Provider answered HTTP ${s}${detail ? `: ${detail}` : ""}`, apiKey), s, attempts);
}

/** Error message of the usual envelopes ({ error: { message } } or { error: "..." } or { message }). */
export function providerMessage(answer: HttpAnswer): string {
  const b = answer.body as { error?: { message?: unknown } | string; message?: unknown } | null;
  if (b && typeof b === "object") {
    if (typeof b.error === "string") return b.error;
    if (b.error && typeof b.error === "object" && typeof b.error.message === "string") return b.error.message;
    if (typeof b.message === "string") return b.message;
  }
  return answer.text.slice(0, 500);
}

/** Endpoint parsed, and its path without trailing slashes ("" for the root). */
export function baseUrl(endpoint: string): { url: URL; path: string } {
  const url = assertOutboundUrl(endpoint, "AI endpoint");
  return { url, path: url.pathname.replace(/\/+$/, "") };
}

