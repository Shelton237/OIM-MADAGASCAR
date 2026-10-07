import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";

/**
 * Secrets at rest (R-NF-10): AES-256-GCM with a key derived from SECRET_KEY (HKDF-SHA256).
 * Stored form: "v1:<iv b64>:<tag b64>:<ciphertext b64>". Decryption happens only inside the worker/service that
 * calls the remote system; no API ever returns a secret, only a hint (last characters of long secrets).
 */

const VERSION = "v1";

function key(secret: string | undefined = process.env.SECRET_KEY): Buffer {
  if (!secret || secret.length < 32) throw new Error("SECRET_KEY must be set (32 characters minimum) to store secrets");
  return Buffer.from(hkdfSync("sha256", secret, "mdp-integrations", "secrets-at-rest-v1", 32));
}

export function encryptSecret(plain: string, secretKey?: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(secretKey), iv);
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return [VERSION, iv.toString("base64"), cipher.getAuthTag().toString("base64"), enc.toString("base64")].join(":");
}

export function decryptSecret(stored: string, secretKey?: string): string {
  const [v, iv, tag, data] = stored.split(":");
  if (v !== VERSION || !iv || !tag || !data) throw new Error("Unsupported secret format");
  const decipher = createDecipheriv("aes-256-gcm", key(secretKey), Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]).toString("utf8");
}

/** Last four characters, only for secrets long enough that this does not weaken them. */
export function secretHint(plain: string): string | null {
  return plain.length >= 12 ? plain.slice(-4) : null;
}

export function sha256(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

/** JSON with sorted keys: the same value always serialises to the same bytes (hashing, idempotency). */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
    .join(",")}}`;
}
