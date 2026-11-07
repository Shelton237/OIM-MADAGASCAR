import { z } from "zod";

/** Docker Compose passes an unset variable as an empty string: treated as "not set" so that the default applies. */
const blankAsUndefined = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);

/**
 * Data-protection variables (ADR-0022, ADR-0027). Shared by the web process (webhook inbox) and the worker (retention
 * purge), which both validate them at start-up.
 */
export const dataProtectionEnvSchema = z.object({
  /** Fallback life of a raw webhook body in `ingestion_inbox` when the worker never processes it (hours). */
  INBOX_FALLBACK_TTL_HOURS: z.preprocess(blankAsUndefined, z.coerce.number().int().min(1).max(168).default(48)),
  /** Projects without a saved retention policy: raw payloads older than N months are minimised; 0 = keep. */
  RETENTION_RAW_PAYLOAD_MONTHS_DEFAULT: z.preprocess(blankAsUndefined, z.coerce.number().int().min(0).max(240).default(24)),
});
export type DataProtectionEnv = z.infer<typeof dataProtectionEnvSchema>;

/** Parsed data-protection variables; throws a readable error naming the offending variable (start-up check). */
export function getDataProtectionEnv(source: Record<string, string | undefined> = process.env): DataProtectionEnv {
  const parsed = dataProtectionEnvSchema.safeParse(source);
  if (!parsed.success) {
    const fields = parsed.error.issues.map((i) => i.path.join(".")).join(", ");
    throw new Error(`Invalid environment configuration: ${fields}`);
  }
  return parsed.data;
}

/** Server-side environment. Nothing deployment-specific is hard-coded (R-NF-1). */
export const serverEnvSchema = dataProtectionEnvSchema.extend({
  DATABASE_URL: z.string().min(1),
  APP_BASE_URL: z.url().default("http://localhost:3000"),
  SECRET_KEY: z.string().min(32, "SECRET_KEY must be at least 32 characters"),
  DEFAULT_LOCALE: z.enum(["fr", "en"]).default("fr"),
  DEFAULT_COUNTRY_CODE: z.string().length(2).default("MG"),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  /** Reverse-proxy hops to trust for X-Forwarded-For (0 = ignore the header). */
  TRUSTED_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(1),
  /** Login rate limit: attempts per window, per IP and per account. */
  LOGIN_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(10),
  LOGIN_RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().min(1).default(300),
  /** Issuer label shown by authenticator applications for the TOTP second factor (ADR-0028). */
  MFA_ISSUER: z.string().trim().min(1).max(64).default("MDP"),
  /**
   * Roles that must enrol a second factor, comma separated. Unknown names are ignored at read time (parseMfaRequiredRoles),
   * so a role that only exists in a later version can be listed in advance. Empty string: nobody is forced.
   */
  MFA_REQUIRED_ROLES: z.string().default("administrator,project_manager,country_analyst,hq_reviewer,regional_reviewer"),
  /** Days a user holding a required role may sign in without a second factor before being blocked. */
  MFA_GRACE_DAYS: z.coerce.number().int().min(0).max(365).default(7),
  /** Validity of a "remember this device" cookie, in days. */
  MFA_TRUSTED_DEVICE_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  /** Demonstration instance: shows an "environment" badge on the sign-in page and in the header. Off in production. */
  DEMO_MODE: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  /** Content Security Policy sent as report-only instead of enforced (incident fallback, ADR-0026). Read by apps/web/proxy.ts. */
  CSP_REPORT_ONLY: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  /** CSP violation reports accepted per client address and per minute (`POST /api/core/csp-report`). */
  CSP_REPORT_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(30),
});
export type ServerEnv = z.infer<typeof serverEnvSchema>;

let cached: ServerEnv | undefined;

export function getServerEnv(source?: Record<string, string | undefined>): ServerEnv {
  if (!source && cached) return cached;
  const parsed = serverEnvSchema.safeParse(source ?? process.env);
  if (!parsed.success) {
    const fields = parsed.error.issues.map((i) => i.path.join(".")).join(", ");
    throw new Error(`Invalid environment configuration: ${fields}`);
  }
  if (!source) cached = parsed.data;
  return parsed.data;
}
