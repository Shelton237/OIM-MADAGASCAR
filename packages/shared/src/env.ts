import { z } from "zod";

/** Server-side environment. Nothing deployment-specific is hard-coded (R-NF-1). */
export const serverEnvSchema = z.object({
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
