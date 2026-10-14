import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Secrets and personal data at rest for the notification gateway (R-NF-10, R-NF-15): AES-256-GCM with a key derived
 * from SECRET_KEY (HKDF-SHA256, own context so a key of another area never decrypts these values). Same stored form as
 * the integrations helpers: "v1:<iv b64>:<tag b64>:<ciphertext b64>".
 */

const VERSION = "v1";

function key(purpose: string, secret: string | undefined = process.env.SECRET_KEY): Buffer {
  if (!secret || secret.length < 32) throw new Error("SECRET_KEY must be set (32 characters minimum) to store secrets");
  return Buffer.from(hkdfSync("sha256", secret, "mdp-notifications", purpose, 32));
}

export function sealSecret(plain: string, secretKey?: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key("secrets-at-rest-v1", secretKey), iv);
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return [VERSION, iv.toString("base64"), cipher.getAuthTag().toString("base64"), enc.toString("base64")].join(":");
}

export function openSecret(stored: string, secretKey?: string): string {
  const [v, iv, tag, data] = stored.split(":");
  if (v !== VERSION || !iv || !tag || !data) throw new Error("Unsupported secret format");
  const decipher = createDecipheriv("aes-256-gcm", key("secrets-at-rest-v1", secretKey), Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]).toString("utf8");
}

/** Keyed hash of a short secret (one-time code): a database dump alone does not allow to test the 10^6 codes. */
export function keyedHash(value: string, secretKey?: string): string {
  return createHmac("sha256", key("one-time-codes-v1", secretKey)).update(value).digest("hex");
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function sameHex(a: string, b: string): boolean {
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

/** Last four characters, only for secrets long enough that this does not weaken them. */
export function hintOf(plain: string): string {
  return plain.length >= 16 ? plain.slice(-4) : "";
}

/** URL-safe random token (acknowledgement links). */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}
