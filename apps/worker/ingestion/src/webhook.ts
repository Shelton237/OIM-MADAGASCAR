import { getDefaultCountryId, hitRateLimit, ServiceError, type Db } from "@mdp/db";
import { clientIp, errorResponse, json, readBodyLimited } from "@mdp/db/http";
import { randomUUID } from "node:crypto";
import { verifyWebhookSecret } from "./connector";
import { dropInbox, findIntakeForm, prepareForInbox, putInbox } from "./inbox";
import { extractKoboUuid } from "./ingest";
import { enqueueSubmission, UNPROTECTED_INBOX_PRIORITY, type JobSender } from "./queue";

/**
 * KoBo REST Services receiver (R-KB-3a). It does the minimum before answering: rate limit, shared secret, size and shape
 * checks, the exclusion of the form's personal questions (R-NF-15, when the form is known and mapped), then it stores
 * the body in the short-lived inbox table, enqueues one pg-boss job that carries only the inbox id and
 * returns 202. Everything else happens in the worker. The whole path is
 * bounded to ~2 s (R-KB-3): the enqueue is abandoned after ENQUEUE_TIMEOUT_MS and answered with 503 so that KoBo retries;
 * the scheduled catch-up recovers anything that still slips through.
 *
 * Form identification: the endpoint configured in each KoBo REST Service carries the asset uid
 * (`/api/ingestion/webhook?asset=<uid>`); when the query parameter is absent or malformed, the worker falls back to the
 * payload's `_xform_id_string`, which KoBo sets to the asset uid. Secret: header `x-mdp-webhook-secret` (KoBo "custom
 * HTTP header"), or `Authorization: Bearer|Token <secret>`; see verifyWebhookSecret for the database/environment rule.
 */

export const MAX_BODY_BYTES = 2 * 1024 * 1024;
export const ENQUEUE_TIMEOUT_MS = 1500;

export interface WebhookOptions {
  rateLimitMax: number;
  rateLimitWindowSeconds: number;
  badSecretMax: number;
}
export const DEFAULT_WEBHOOK_OPTIONS: WebhookOptions = {
  rateLimitMax: Number(process.env.WEBHOOK_RATE_LIMIT_MAX ?? 600),
  rateLimitWindowSeconds: Number(process.env.WEBHOOK_RATE_LIMIT_WINDOW_SECONDS ?? 60),
  badSecretMax: 20,
};

function presentedSecret(req: Request): string | null {
  const h = req.headers.get("x-mdp-webhook-secret");
  if (h) return h.trim();
  const auth = req.headers.get("authorization");
  const m = auth ? /^(?:Bearer|Token)\s+(.+)$/i.exec(auth) : null;
  return m?.[1]?.trim() ?? null;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("enqueue_timeout")), ms);
    p.then(
      (v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); reject(e); },
    );
  });
}

export async function handleWebhook(
  req: Request,
  deps: { db: Db; sender: () => Promise<JobSender>; options?: Partial<WebhookOptions> },
): Promise<Response> {
  const requestId = req.headers.get("x-request-id")?.slice(0, 64) || randomUUID();
  const opts = { ...DEFAULT_WEBHOOK_OPTIONS, ...deps.options };
  const respond = (body: unknown, status: number, headers?: Record<string, string>) => {
    const res = json(body, { status, ...(headers ? { headers } : {}) });
    res.headers.set("x-request-id", requestId);
    return res;
  };
  const fail = (code: string, message: string, status: number, headers?: Record<string, string>) => respond({ error: { code, message } }, status, headers);
  try {
    if (req.method !== "POST") return fail("method_not_allowed", "POST only", 405, { allow: "POST" });
    const ip = clientIp(req) ?? "unknown";

    const rl = await hitRateLimit(deps.db, `kobo-webhook:${ip}`, opts.rateLimitMax, opts.rateLimitWindowSeconds);
    if (!rl.allowed) return fail("rate_limited", "Too many requests", 429, { "retry-after": String(rl.retryAfterSeconds) });

    const countryId = await getDefaultCountryId(deps.db);
    if (!(await verifyWebhookSecret(deps.db, countryId, presentedSecret(req)))) {
      const bad = await hitRateLimit(deps.db, `kobo-webhook-bad:${ip}`, opts.badSecretMax, opts.rateLimitWindowSeconds);
      if (!bad.allowed) return fail("rate_limited", "Too many requests", 429, { "retry-after": String(bad.retryAfterSeconds) });
      return fail("unauthenticated", "Invalid webhook secret", 401);
    }

    // Read as a stream and stop at MAX_BODY_BYTES *bytes*: a missing or false Content-Length cannot make the server
    // buffer more, and multi-byte characters are counted as sent on the wire (not as UTF-16 code units).
    let bounded: Request;
    try {
      bounded = await readBodyLimited(req, MAX_BODY_BYTES);
    } catch (err) {
      if (err instanceof ServiceError && err.code === "validation_failed") return fail("payload_too_large", "Payload too large", 413);
      throw err;
    }
    const text = await bounded.text();
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      return fail("bad_request", "Body must be valid JSON", 400);
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return fail("bad_request", "Body must be a JSON object", 400);
    const koboUuid = extractKoboUuid(payload as Record<string, unknown>);
    if (!koboUuid) return fail("validation_failed", "Submission has no valid _uuid", 422);

    const assetParam = new URL(req.url).searchParams.get("asset");
    const assetUid = assetParam && /^[A-Za-z0-9_-]{1,64}$/.test(assetParam) ? assetParam : null;
    let jobId: string | null;
    let inboxId: string | null = null;
    try {
      // Exclusion before storage (R-NF-15, ADR-0011, ADR-0027): when the form is known and mapped, its excluded
      // questions never reach the inbox table; otherwise the row is flagged and processed first. The body then waits
      // in the inbox table and the job only carries its id (no personal data in pg-boss, 0078).
      const intake = prepareForInbox(payload as Record<string, unknown>, await withTimeout(findIntakeForm(deps.db, countryId, assetUid, payload as Record<string, unknown>), ENQUEUE_TIMEOUT_MS));
      inboxId = await withTimeout(
        putInbox(deps.db, { countryId, koboUuid, payload: intake.payload, rawPersonalDataPossible: intake.rawPersonalDataPossible, formId: intake.formId }),
        ENQUEUE_TIMEOUT_MS,
      );
      const sender = await withTimeout(deps.sender(), ENQUEUE_TIMEOUT_MS);
      jobId = await withTimeout(
        enqueueSubmission(sender, { countryId, inboxId, assetUid, receivedAt: new Date().toISOString(), source: "webhook" }, koboUuid, {
          priority: intake.rawPersonalDataPossible ? UNPROTECTED_INBOX_PRIORITY : undefined,
        }),
        ENQUEUE_TIMEOUT_MS,
      );
    } catch {
      if (inboxId) await dropInbox(deps.db, inboxId).catch(() => undefined);
      return fail("unavailable", "Could not queue the submission, please retry", 503, { "retry-after": "30" });
    }
    // An identical submission already queued: its own inbox row will be read, this copy is not needed.
    if (jobId === null && inboxId) await dropInbox(deps.db, inboxId).catch(() => undefined);
    // A null job id means an identical submission is already queued: still an acknowledgement.
    return respond({ status: "accepted", duplicate: jobId === null }, 202);
  } catch (err) {
    return errorResponse(err, requestId);
  }
}
