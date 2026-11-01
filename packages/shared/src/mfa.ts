import { z } from "zod";
import { ROLES, type Role } from "./roles";

/**
 * Second factor (ADR-0028). Pure definitions shared by the server and the interface: no cryptography here (the TOTP
 * computation lives in @mdp/db where node:crypto is available), only the vocabulary, the role obligation and the
 * input schemas.
 *
 * Two independent notions, so that an identity provider (OIDC / Entra ID) can be added later without a redesign:
 *   - AuthenticationMethod: how the first factor was checked ("password" today, "oidc" later: the provider then
 *     usually carries its own MFA and the platform does not ask for a second one);
 *   - SecondFactorMethod: what the platform itself verifies after the first factor ("totp" today).
 */
export const AUTHENTICATION_METHODS = ["password", "oidc"] as const;
export type AuthenticationMethod = (typeof AUTHENTICATION_METHODS)[number];

export const SECOND_FACTOR_METHODS = ["totp"] as const;
export type SecondFactorMethod = (typeof SECOND_FACTOR_METHODS)[number];

/** TOTP parameters (RFC 6238), the same for every account; also encoded in the otpauth URL. */
export const TOTP_PERIOD_SECONDS = 30;
export const TOTP_DIGITS = 6;
export const TOTP_ALGORITHM = "SHA1";
/** Accepted drift, in steps, on each side of the current step (clock skew of the phone, typing time). */
export const TOTP_WINDOW_STEPS = 1;
/** Secret length in bytes (160 bits, the RFC 4226 recommendation). */
export const TOTP_SECRET_BYTES = 20;

/** Lifetime of the intermediate session created by a valid password while the second factor is pending. */
export const MFA_PENDING_SESSION_MINUTES = 5;
/** Recovery codes issued at enrolment, each usable once. */
export const MFA_RECOVERY_CODE_COUNT = 10;

/** Obligation of a user to hold a second factor, computed from the roles listed in MFA_REQUIRED_ROLES. */
export type MfaObligation =
  /** No required role, or the factor is enrolled. */
  | { status: "none" }
  /** Required role, no factor yet; the user may still sign in until `graceEndsAt`. */
  | { status: "grace"; graceEndsAt: Date }
  /** Required role, no factor, grace period over: every call except enrolment is refused. */
  | { status: "blocked"; graceEndsAt: Date };

/**
 * Reads the comma separated list of roles and keeps those the platform knows (ROLES is read at call time, so a role
 * introduced by a later version is honoured as soon as it exists and ignored before).
 */
export function parseMfaRequiredRoles(raw: string | undefined | null, known: readonly string[] = ROLES): Role[] {
  if (!raw) return [];
  const out = new Set<Role>();
  for (const part of raw.split(",")) {
    const name = part.trim();
    if (name && known.includes(name)) out.add(name as Role);
  }
  return [...out];
}

/** True when the user holds at least one of the roles that require a second factor (any project). */
/** The grants of a user, reduced to what the obligation needs (AuthUser and SessionUser both satisfy it). */
export interface RoleHolder {
  memberships: readonly { role: Role }[];
}

export function holdsMfaRequiredRole(user: RoleHolder, requiredRoles: readonly Role[]): boolean {
  if (requiredRoles.length === 0) return false;
  return user.memberships.some((m) => requiredRoles.includes(m.role));
}

export interface MfaObligationInput {
  user: RoleHolder;
  mfaEnabled: boolean;
  /** When the grace period started (first sign-in after the obligation applied); null while never started. */
  graceStartedAt: Date | null;
  requiredRoles: readonly Role[];
  graceDays: number;
  now?: Date;
}

/** Pure decision used by the session check and by the interface banner. */
export function mfaObligation(input: MfaObligationInput): MfaObligation {
  if (input.mfaEnabled || !holdsMfaRequiredRole(input.user, input.requiredRoles)) return { status: "none" };
  const now = input.now ?? new Date();
  // The grace period is counted from the first sign-in that noticed the obligation; until then nothing is blocked.
  const start = input.graceStartedAt ?? now;
  const graceEndsAt = new Date(start.getTime() + input.graceDays * 86_400_000);
  return now >= graceEndsAt && input.graceStartedAt !== null ? { status: "blocked", graceEndsAt } : { status: "grace", graceEndsAt };
}

// ---- Base32 (RFC 4648, no padding): the encoding every authenticator application expects for the secret ---------

export const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

/** Tolerant of spaces, hyphens, lower case and trailing "=" (hand-typed secrets). Throws on any other character. */
export function base32Decode(text: string): Uint8Array {
  const clean = text.toUpperCase().replace(/[\s-]/g, "").replace(/=+$/, "");
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx < 0) throw new Error("Invalid base32 character");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Uint8Array.from(out);
}

/** otpauth URL (Key Uri Format) scanned by the authenticator application; the issuer appears in both places on purpose. */
export function otpauthUrl(input: { issuer: string; account: string; secretBase32: string }): string {
  // A colon would be read as the label separator by some applications.
  const issuer = input.issuer.replace(/:/g, " ").replace(/\s+/g, " ").trim();
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(input.account)}`;
  const params = new URLSearchParams({
    secret: input.secretBase32,
    issuer,
    algorithm: TOTP_ALGORITHM,
    digits: String(TOTP_DIGITS),
    period: String(TOTP_PERIOD_SECONDS),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

// ---- Input schemas ------------------------------------------------------------------------------------------------

/** Six digits; spaces typed between groups are removed. */
export const totpCodeSchema = z
  .string()
  .transform((s) => s.replace(/\s+/g, ""))
  .pipe(z.string().regex(/^\d{6}$/, "Code must be 6 digits"));

/** Recovery code as issued ("xxxxx-xxxxx", base32 alphabet); case and separators are normalised. */
export const recoveryCodeSchema = z
  .string()
  .transform((s) => s.toUpperCase().replace(/[^A-Z2-7]/g, ""))
  .pipe(z.string().length(10, "Recovery code must have 10 characters"));

export const mfaVerifyInputSchema = z
  .object({
    code: totpCodeSchema.optional(),
    recoveryCode: recoveryCodeSchema.optional(),
    rememberDevice: z.boolean().default(false),
  })
  .refine((v) => (v.code !== undefined) !== (v.recoveryCode !== undefined), { message: "Provide a code or a recovery code" });
export type MfaVerifyInput = z.infer<typeof mfaVerifyInputSchema>;

export const mfaConfirmInputSchema = z.object({ code: totpCodeSchema });

export const mfaDisableInputSchema = z.object({
  password: z.string().min(1).max(256),
  code: totpCodeSchema,
});

export const mfaRecoveryCodesInputSchema = z.object({ code: totpCodeSchema });
