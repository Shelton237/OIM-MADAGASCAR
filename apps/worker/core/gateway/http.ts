import { DeliveryError, OutboundRefusedError } from "@mdp/db";

/**
 * fetch-compatible function. In production it is the outbound guard of @mdp/db (`createGuardedFetch`: HTTPS only,
 * public addresses only after DNS resolution, redirects refused, ADR-0022); tests inject a fake.
 */
export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal; redirect?: "manual" }) => Promise<{
  status: number;
  ok: boolean;
  text(): Promise<string>;
}>;

export interface HttpResult {
  status: number;
  json: unknown;
}

/**
 * Sends one request and classifies the outcome: 2xx is a success; 408, 425, 429 and 5xx are retried; other 4xx are
 * permanent. The error message carries the status and the provider's error code only: provider messages may repeat
 * the phone number, which must never reach the logs or the outbox. A URL refused by the outbound guard (non-public
 * address, plain http, redirect) is a permanent failure with code `outbound_refused`; a 3xx answer is never followed.
 */
export async function send(fetchImpl: FetchLike, url: string, init: { method?: string; headers: Record<string, string>; body?: string }, timeoutMs = 15_000): Promise<HttpResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res: Awaited<ReturnType<FetchLike>>;
  try {
    res = await fetchImpl(url, { method: init.method ?? "POST", headers: init.headers, body: init.body, signal: controller.signal, redirect: "manual" });
  } catch (err) {
    if (isOutboundRefusal(err)) throw new DeliveryError(`outbound_refused (${err.reason})`, true, "outbound_refused");
    const aborted = (err as { name?: string }).name === "AbortError";
    throw new DeliveryError(aborted ? "timeout" : "network_error", false, aborted ? "timeout" : "network");
  } finally {
    clearTimeout(timer);
  }
  // Defence in depth for an injected fetch that is not the guard: a redirect is refused, never followed.
  if (res.status >= 300 && res.status < 400) throw new DeliveryError("outbound_refused (redirect)", true, "outbound_refused");
  const text = await res.text().catch(() => "");
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (res.ok) return { status: res.status, json };
  const code = providerErrorCode(json);
  const retry = res.status === 408 || res.status === 425 || res.status === 429 || res.status >= 500;
  throw new DeliveryError(`http_${res.status}${code ? ` (${code})` : ""}`, !retry, code ?? `http_${res.status}`);
}

/** Error code of Twilio ({ code }), Meta ({ error: { code } }) or a generic API ({ error: "..." } / { code }). */
function providerErrorCode(json: unknown): string | null {
  if (!json || typeof json !== "object") return null;
  const j = json as { code?: unknown; error?: unknown };
  if (j.error && typeof j.error === "object" && (j.error as { code?: unknown }).code !== undefined) return String((j.error as { code: unknown }).code).slice(0, 32);
  if (typeof j.code === "string" || typeof j.code === "number") return String(j.code).slice(0, 32);
  if (typeof j.error === "string") return j.error.replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 32) || null;
  return null;
}

/** OutboundRefusedError of @mdp/db, also recognised by its public code (several copies of the package in a bundle). */
function isOutboundRefusal(err: unknown): err is { reason: string } {
  if (err instanceof OutboundRefusedError) return true;
  const e = err as { code?: unknown; reason?: unknown } | null;
  return !!e && e.code === "outbound_refused" && typeof e.reason === "string";
}
