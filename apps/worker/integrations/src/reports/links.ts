import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";

/**
 * Signed, expiring download links of a report file, put in a distribution e-mail when the attachments are too large
 * for the mail server (REPORT_MAIL_ATTACH_MAX_MB). The link carries the version id, the format and an expiry; the
 * signature is an HMAC-SHA256 with a key derived from SECRET_KEY (HKDF, its own label, so it is unrelated to the key
 * that encrypts secrets). Anybody holding the link can download that one file until it expires: the e-mail goes only
 * to the recipients chosen for the distribution, the download is audited, and rotating SECRET_KEY revokes every link.
 */

export const LINK_FORMATS = ["docx", "xlsx", "pptx", "pdf"] as const;
export type LinkFormat = (typeof LINK_FORMATS)[number];
export const DEFAULT_LINK_TTL_HOURS = 168;

function linkKey(secret: string | undefined): Buffer {
  if (!secret || secret.length < 32) throw new Error("SECRET_KEY must be set (32 characters minimum) to sign download links");
  return Buffer.from(hkdfSync("sha256", secret, "mdp-integrations", "report-links-v1", 32));
}

function mac(runId: string, format: LinkFormat, exp: number, secret: string | undefined): string {
  return createHmac("sha256", linkKey(secret)).update(`${runId}|${format}|${exp}`).digest("base64url");
}

/** Lifetime of a link from REPORT_LINK_TTL_HOURS (1 to 720), 168 hours (7 days) by default. */
export function linkTtlHours(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.REPORT_LINK_TTL_HOURS);
  return Number.isInteger(n) && n >= 1 && n <= 720 ? n : DEFAULT_LINK_TTL_HOURS;
}

export function signReportLink(input: { runId: string; format: LinkFormat; expiresAt: Date }, secret: string | undefined = process.env.SECRET_KEY) {
  const exp = Math.floor(input.expiresAt.getTime() / 1000);
  return { exp, sig: mac(input.runId, input.format, exp, secret) };
}

/** Absolute URL of the public download route (`GET /api/integrations/report-files/:runId/:format?exp=&sig=`). */
export function reportLinkUrl(baseUrl: string, input: { runId: string; format: LinkFormat; expiresAt: Date }, secret?: string): string {
  const { exp, sig } = signReportLink(input, secret);
  const url = new URL(`/api/integrations/report-files/${encodeURIComponent(input.runId)}/${input.format}`, baseUrl);
  url.searchParams.set("exp", String(exp));
  url.searchParams.set("sig", sig);
  return url.toString();
}

export type LinkCheck = { ok: true } | { ok: false; reason: "invalid" | "expired" };

/** Checks a link: format known, signature valid (constant time), not expired. */
export function verifyReportLink(
  input: { runId: string; format: string; exp: string | null; sig: string | null },
  now: Date = new Date(),
  secret: string | undefined = process.env.SECRET_KEY,
): LinkCheck {
  if (!(LINK_FORMATS as readonly string[]).includes(input.format)) return { ok: false, reason: "invalid" };
  if (!input.exp || !/^\d{1,12}$/.test(input.exp) || !input.sig || !/^[A-Za-z0-9_-]{20,100}$/.test(input.sig)) return { ok: false, reason: "invalid" };
  const exp = Number(input.exp);
  const expected = Buffer.from(mac(input.runId, input.format as LinkFormat, exp, secret));
  const given = Buffer.from(input.sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return { ok: false, reason: "invalid" };
  if (exp * 1000 < now.getTime()) return { ok: false, reason: "expired" };
  return { ok: true };
}
