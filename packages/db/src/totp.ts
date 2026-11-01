import { createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import {
  BASE32_ALPHABET,
  TOTP_DIGITS,
  TOTP_PERIOD_SECONDS,
  TOTP_SECRET_BYTES,
  TOTP_WINDOW_STEPS,
  base32Decode,
  base32Encode,
} from "@mdp/shared";

/**
 * HOTP (RFC 4226) and TOTP (RFC 6238) with HMAC-SHA1, the parameters every authenticator application supports.
 * Pure functions over node:crypto: no dependency added (ADR-0028). The database services live in ./mfa.ts.
 */

export interface TotpOptions {
  digits?: number;
  periodSeconds?: number;
  algorithm?: "sha1" | "sha256" | "sha512";
}

/** Fresh random secret, base32 encoded (what the user scans or types). */
export function generateTotpSecret(bytes: number = TOTP_SECRET_BYTES): string {
  return base32Encode(randomBytes(bytes));
}

export function hotp(secret: Uint8Array, counter: number | bigint, opts: TotpOptions = {}): string {
  const digits = opts.digits ?? TOTP_DIGITS;
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac(opts.algorithm ?? "sha1", Buffer.from(secret)).update(buf).digest();
  const offset = (mac[mac.length - 1] as number) & 0x0f;
  const binary =
    (((mac[offset] as number) & 0x7f) << 24) |
    (((mac[offset + 1] as number) & 0xff) << 16) |
    (((mac[offset + 2] as number) & 0xff) << 8) |
    ((mac[offset + 3] as number) & 0xff);
  return String(binary % 10 ** digits).padStart(digits, "0");
}

/** Time step of an instant (RFC 6238, T0 = 0). */
export function totpStep(atMs: number, periodSeconds: number = TOTP_PERIOD_SECONDS): number {
  return Math.floor(atMs / 1000 / periodSeconds);
}

export function totp(secretBase32: string, atMs: number = Date.now(), opts: TotpOptions = {}): string {
  return hotp(base32Decode(secretBase32), totpStep(atMs, opts.periodSeconds), opts);
}

export interface VerifyTotpInput {
  secretBase32: string;
  code: string;
  now?: number;
  /** Steps accepted on each side of the current one. */
  windowSteps?: number;
  /** Highest step already accepted for this secret: it and anything older is refused (no replay). */
  lastUsedStep?: number | null;
  opts?: TotpOptions;
}

/**
 * Constant-time comparison over the window. Returns the matched step (to store as lastUsedStep) or null.
 * Every candidate is computed and compared whatever happens, so timing does not reveal which step matched.
 */
export function verifyTotp(input: VerifyTotpInput): number | null {
  const digits = input.opts?.digits ?? TOTP_DIGITS;
  if (!/^\d+$/.test(input.code) || input.code.length !== digits) return null;
  const secret = base32Decode(input.secretBase32);
  const current = totpStep(input.now ?? Date.now(), input.opts?.periodSeconds);
  const window = input.windowSteps ?? TOTP_WINDOW_STEPS;
  const given = Buffer.from(input.code, "utf8");
  let matched: number | null = null;
  for (let step = current - window; step <= current + window; step++) {
    const candidate = Buffer.from(hotp(secret, step, input.opts), "utf8");
    const ok = candidate.length === given.length && timingSafeEqual(candidate, given);
    if (ok && matched === null) matched = step;
  }
  if (matched === null) return null;
  if (input.lastUsedStep !== null && input.lastUsedStep !== undefined && matched <= input.lastUsedStep) return null;
  return matched;
}

/** Recovery code "xxxxx-xxxxx" over the base32 alphabet (50 bits of entropy), easy to read aloud and to type. */
export function generateRecoveryCode(): string {
  const pick = () => BASE32_ALPHABET[randomInt(BASE32_ALPHABET.length)] as string;
  const part = () => Array.from({ length: 5 }, pick).join("");
  return `${part()}-${part()}`;
}

/** Canonical form stored and compared: upper case, separators removed. */
export function normalizeRecoveryCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z2-7]/g, "");
}
