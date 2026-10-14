import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { eq } from "drizzle-orm";
import { assertOutboundUrl, auditActor, recordAudit, ServiceError, koboConnectors, type Db, type Executor, type KoboConnectorRow, type RequestContext } from "@mdp/db";
import type { UpdateConnectorInput } from "@mdp/shared";
import { decryptSecret, encryptSecret, last4, matchesSecretHash } from "./crypto";
import { KoboClient, KoboError } from "./kobo";
import { sha256, truncate } from "./text";

/**
 * KoBo connection settings (R-KB-8): server URL and API token come from the database (token encrypted, write-only) and,
 * when nothing is stored, from the environment (KOBO_BASE_URL, KOBO_API_TOKEN, KOBO_WEBHOOK_SECRET).
 * Precedence is always "database wins": once a token or a webhook secret has been saved from the console, the
 * environment value is ignored.
 */

/** Values that stand for "no token" in templates and environments; they must never trigger a network call. */
export function isPlaceholderToken(token: string | null | undefined): boolean {
  const t = (token ?? "").trim();
  return t === "" || /^(not[-_ ]?configured|change[-_ ]?me|none|null|undefined|todo|xxx+)$/i.test(t);
}

/** Shortest environment webhook secret accepted; shorter values are treated as placeholders. */
export const MIN_ENV_WEBHOOK_SECRET_LENGTH = 16;

/** KOBO_WEBHOOK_SECRET when it is a usable secret (not empty, not a template placeholder, long enough), else null. */
export function envWebhookSecret(): string | null {
  const v = (process.env.KOBO_WEBHOOK_SECRET ?? "").trim();
  if (isPlaceholderToken(v) || v.length < MIN_ENV_WEBHOOK_SECRET_LENGTH) return null;
  return v;
}

/**
 * Single state for the console:
 * - `not_configured`: no server URL or no real token;
 * - `untested`: URL and token saved but never verified (a new token or URL resets to this state);
 * - `ok` / `error` / `unauthorized`: outcome of the last test or catch-up.
 */
export type ConnectorStatus = "not_configured" | "untested" | "ok" | "error" | "unauthorized";

export interface ConnectorView {
  status: ConnectorStatus;
  statusMessage: string | null;
  configured: boolean;
  source: "database" | "environment" | "none";
  baseUrl: string | null;
  authStatus: "unconfigured" | "ok" | "error" | "unauthorized";
  /** Only the last four characters of the token are ever returned. */
  tokenLast4: string | null;
  tokenSet: boolean;
  webhookSecretSet: boolean;
  /** `database` once a secret was generated in the console (the environment one is then refused). */
  webhookSecretSource: "database" | "environment" | "none";
  webhookSecretLast4: string | null;
  /** Absolute URL of the webhook receiver built from APP_BASE_URL, null when it is not set. */
  webhookUrl: string | null;
  restServiceActive: boolean;
  lastWebhookAt: Date | null;
  lastCatchupAt: Date | null;
  lastSubmissionAt: Date | null;
  catchUpIntervalMin: number;
  failureCount: number;
  alertAfterFailures: number;
  alertRecipients: string[];
  lastError: string | null;
  lastCheckedAt: Date | null;
}

export async function getConnectorRow(db: Executor, countryId: string): Promise<KoboConnectorRow | null> {
  const [row] = await db.select().from(koboConnectors).where(eq(koboConnectors.countryId, countryId));
  return row ?? null;
}

/** Credentials usable right now, or null when KoBo is not configured. Never exposed through the API. */
export async function loadKoboCredentials(db: Executor, countryId: string): Promise<{ baseUrl: string; token: string } | null> {
  const row = await getConnectorRow(db, countryId);
  if (row?.baseUrl && row.tokenEncrypted) {
    const token = decryptSecret(row.tokenEncrypted);
    return isPlaceholderToken(token) ? null : { baseUrl: row.baseUrl, token };
  }
  const baseUrl = row?.baseUrl ?? process.env.KOBO_BASE_URL;
  const token = process.env.KOBO_API_TOKEN;
  if (baseUrl && token && !isPlaceholderToken(token) && !row?.tokenEncrypted && envTokenUsableWith(baseUrl)) return { baseUrl, token };
  return null;
}

/** Scheme, host and port of a URL; null when it cannot be parsed. */
export function originOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/**
 * The environment token is bound to the origin of KOBO_BASE_URL: a server URL saved in the console that points
 * elsewhere never receives it (the administrator must then save a token for that server).
 */
export function envTokenUsableWith(baseUrl: string): boolean {
  const envBase = process.env.KOBO_BASE_URL;
  if (!envBase) return false;
  return originOf(envBase) !== null && originOf(envBase) === originOf(baseUrl);
}

function credentialsRequired(previousOrigin: string | null, origin: string | null): ServiceError {
  const err = new ServiceError("validation_failed", "The server URL moved to another origin: enter the API token again in the same request", { previousOrigin, origin });
  Object.defineProperty(err, "code", { value: "credentials_required", enumerable: true });
  return err;
}

export async function getKoboClient(db: Executor, countryId: string, fetchImpl?: typeof fetch): Promise<KoboClient | null> {
  const creds = await loadKoboCredentials(db, countryId);
  if (!creds) return null;
  return new KoboClient({ ...creds, ...(fetchImpl ? { fetch: fetchImpl } : {}) });
}

export async function getConnectorView(db: Executor, countryId: string): Promise<ConnectorView> {
  const row = await getConnectorRow(db, countryId);
  const last = await db.execute<{ last: Date | null }>(sql`SELECT max(last_submission_at) AS last FROM forms WHERE country_id = ${countryId}`);
  const creds = await loadKoboCredentials(db, countryId);
  const fromEnv = !!creds && !row?.tokenEncrypted;
  const lastWebhookAt = row?.lastWebhookAt ?? null;
  const interval = row?.catchUpIntervalMin ?? 15;
  const envToken = process.env.KOBO_API_TOKEN;
  const authStatus = (row?.authStatus as ConnectorView["authStatus"] | undefined) ?? "unconfigured";
  let status: ConnectorStatus;
  let statusMessage: string | null = null;
  if (!creds) {
    status = "not_configured";
    statusMessage = "KoBo is not configured: set the server URL and a real API token.";
  } else if (authStatus === "unconfigured") {
    status = "untested";
    statusMessage = "The token has not been verified yet: use Test connection.";
  } else {
    status = authStatus;
  }
  const quiet = status === "not_configured" || status === "untested";
  const envSecret = envWebhookSecret();
  const webhookSecretSource = row?.webhookSecretHash ? "database" : envSecret ? "environment" : "none";
  return {
    status,
    statusMessage,
    configured: !!creds,
    source: !creds ? "none" : fromEnv ? "environment" : "database",
    baseUrl: creds?.baseUrl ?? row?.baseUrl ?? null,
    authStatus,
    tokenLast4: row?.tokenLast4 ?? (fromEnv && envToken && !isPlaceholderToken(envToken) ? last4(envToken) : null),
    tokenSet: !!creds,
    webhookSecretSet: webhookSecretSource !== "none",
    webhookSecretSource,
    webhookSecretLast4: row?.webhookSecretHash ? (row.webhookSecretLast4 ?? null) : null,
    webhookUrl: webhookUrl(),
    // The REST Service is considered active when a notification arrived within three catch-up intervals (at least one hour).
    restServiceActive: !!lastWebhookAt && Date.now() - lastWebhookAt.getTime() < Math.max(3 * interval, 60) * 60_000,
    lastWebhookAt,
    lastCatchupAt: row?.lastCatchupAt ?? null,
    lastSubmissionAt: last.rows[0]?.last ?? null,
    catchUpIntervalMin: interval,
    failureCount: quiet ? 0 : (row?.consecutiveFailures ?? 0),
    alertAfterFailures: row?.alertAfterFailures ?? 3,
    alertRecipients: row?.alertRecipients ?? [],
    lastError: quiet ? null : (row?.lastError ?? null),
    lastCheckedAt: row?.lastCheckedAt ?? null,
  };
}

/** `${APP_BASE_URL}/api/ingestion/webhook`, or null when APP_BASE_URL is not a valid URL. */
export function webhookUrl(): string | null {
  const base = process.env.APP_BASE_URL;
  if (!base) return null;
  try {
    return new URL("/api/ingestion/webhook", base).toString();
  } catch {
    return null;
  }
}

export async function updateConnector(db: Db, ctx: RequestContext, patch: UpdateConnectorInput): Promise<ConnectorView> {
  const countryId = ctx.actor.countryId;
  await db.transaction(async (tx) => {
    const before = await getConnectorRow(tx, countryId);
    const set: Partial<typeof koboConnectors.$inferInsert> = { updatedBy: ctx.actor.id, updatedAt: new Date() };
    if (patch.baseUrl !== undefined) {
      set.baseUrl = patch.baseUrl.replace(/\/+$/, "");
      // Scheme, embedded credentials, literal private address (ADR-0022); the host is resolved before each call.
      assertOutboundUrl(set.baseUrl, "KoBo server URL");
      // The stored token is bound to the origin of the server it was saved for: a new origin needs a new token in the
      // same request, so that the old token is never sent to another host.
      const previous = originOf(before?.baseUrl);
      if (before?.tokenEncrypted && patch.token === undefined && previous !== null && previous !== originOf(set.baseUrl)) {
        throw credentialsRequired(previous, originOf(set.baseUrl));
      }
      // A new server invalidates what was known about the previous one.
      if (set.baseUrl !== before?.baseUrl) Object.assign(set, { authStatus: "unconfigured", lastError: null, consecutiveFailures: 0, alertedAt: null });
    }
    if (patch.token !== undefined) {
      if (isPlaceholderToken(patch.token)) throw new ServiceError("validation_failed", "This is not a real API token");
      set.tokenEncrypted = encryptSecret(patch.token);
      set.tokenLast4 = last4(patch.token);
      Object.assign(set, { authStatus: "unconfigured", lastError: null, consecutiveFailures: 0, alertedAt: null });
    }
    if (patch.catchUpIntervalMin !== undefined) set.catchUpIntervalMin = patch.catchUpIntervalMin;
    if (patch.alertAfterFailures !== undefined) set.alertAfterFailures = patch.alertAfterFailures;
    if (patch.alertRecipients !== undefined) set.alertRecipients = patch.alertRecipients;
    await tx.insert(koboConnectors).values({ countryId, ...set }).onConflictDoUpdate({ target: koboConnectors.countryId, set });
    // The audit record never carries the token itself, only the fact that it was replaced (and its last 4 characters).
    await recordAudit(tx, {
      actor: auditActor(ctx.actor), countryId, action: "connector.update", entityType: "kobo_connector", entityId: countryId,
      ip: ctx.ip, requestId: ctx.requestId,
      previous: before ? { baseUrl: before.baseUrl, tokenLast4: before.tokenLast4, catchUpIntervalMin: before.catchUpIntervalMin, alertAfterFailures: before.alertAfterFailures, alertRecipients: before.alertRecipients } : null,
      next: { baseUrl: patch.baseUrl, tokenReplaced: patch.token !== undefined, tokenLast4: patch.token ? last4(patch.token) : undefined, catchUpIntervalMin: patch.catchUpIntervalMin, alertAfterFailures: patch.alertAfterFailures, alertRecipients: patch.alertRecipients },
    });
  });
  return getConnectorView(db, countryId);
}

export interface ConnectionTest {
  ok: boolean;
  status: ConnectorView["authStatus"];
  code?: string;
  message?: string;
}

/** "Test connection": one authenticated call; the outcome is stored as the connector status. */
export async function testConnection(db: Db, countryId: string, fetchImpl?: typeof fetch): Promise<ConnectionTest> {
  let result: ConnectionTest;
  try {
    const client = await getKoboClient(db, countryId, fetchImpl);
    if (!client) throw new KoboError("not_configured", "KoBo server URL and token are not configured");
    await client.testConnection();
    result = { ok: true, status: "ok" };
  } catch (err) {
    const e = err instanceof KoboError ? err : new KoboError("network", (err as Error).message);
    // 401 and 403 on the asset list both mean the token cannot be used: shown as "token refused".
    const status = e.code === "unauthorized" || e.code === "forbidden" ? "unauthorized" : e.code === "not_configured" ? "unconfigured" : "error";
    result = { ok: false, status, code: e.code, message: truncate(e.message, 300) };
  }
  await db.insert(koboConnectors).values({ countryId, authStatus: result.status, lastError: result.ok ? null : (result.message ?? null), lastCheckedAt: new Date() })
    .onConflictDoUpdate({ target: koboConnectors.countryId, set: { authStatus: result.status, lastError: result.ok ? null : (result.message ?? null), lastCheckedAt: new Date() } });
  return result;
}

/** Generates the shared secret KoBo REST Services must send; returned once, only its hash is stored. */
export async function rotateWebhookSecret(db: Db, ctx: RequestContext): Promise<{ secret: string; last4: string }> {
  const countryId = ctx.actor.countryId;
  const secret = randomBytes(32).toString("base64url");
  await db.transaction(async (tx) => {
    const set = { webhookSecretHash: sha256(secret), webhookSecretLast4: last4(secret), updatedBy: ctx.actor.id, updatedAt: new Date() };
    await tx.insert(koboConnectors).values({ countryId, ...set }).onConflictDoUpdate({ target: koboConnectors.countryId, set });
    await recordAudit(tx, { actor: auditActor(ctx.actor), countryId, action: "connector.webhook_secret.rotate", entityType: "kobo_connector", entityId: countryId, ip: ctx.ip, requestId: ctx.requestId, next: { last4: last4(secret) } });
  });
  return { secret, last4: last4(secret) };
}

/**
 * Constant-time check of the secret presented by KoBo. The secret generated in the console (database hash) wins: once
 * it exists, KOBO_WEBHOOK_SECRET is no longer accepted. The environment secret is only a bootstrap fallback, and a
 * placeholder ("not-configured", "changeme", too short...) is never accepted.
 */
export async function verifyWebhookSecret(db: Executor, countryId: string, presented: string | null): Promise<boolean> {
  if (!presented) return false;
  const row = await getConnectorRow(db, countryId);
  if (row?.webhookSecretHash) return matchesSecretHash(presented, row.webhookSecretHash);
  const envSecret = envWebhookSecret();
  return !!envSecret && matchesSecretHash(presented, sha256(envSecret));
}

export { ServiceError };
