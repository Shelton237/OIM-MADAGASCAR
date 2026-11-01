import { describe, expect, it } from "vitest";
import { base32Decode, base32Encode } from "@mdp/shared";
import { generateRecoveryCode, generateTotpSecret, hotp, normalizeRecoveryCode, totp, verifyTotp } from "../src/totp";

// RFC 4226 appendix D: secret "12345678901234567890".
const RFC4226_SECRET = new TextEncoder().encode("12345678901234567890");
const RFC4226_HOTP = ["755224", "287082", "359152", "969429", "338314", "254676", "287922", "162583", "399871", "520489"];

// RFC 6238 appendix B, 8 digits; the SHA-1 column uses the 20-byte seed, SHA-256 a 32-byte seed, SHA-512 a 64-byte seed.
const seed = (len: number) => Buffer.from("1234567890".repeat(7).slice(0, len));
const RFC6238 = [
  { t: 59, sha1: "94287082", sha256: "46119246", sha512: "90693936" },
  { t: 1111111109, sha1: "07081804", sha256: "68084774", sha512: "25091201" },
  { t: 1111111111, sha1: "14050471", sha256: "67062674", sha512: "99943326" },
  { t: 1234567890, sha1: "89005924", sha256: "91819424", sha512: "93441116" },
  { t: 2000000000, sha1: "69279037", sha256: "90698825", sha512: "38618901" },
  { t: 20000000000, sha1: "65353130", sha256: "77737706", sha512: "47863826" },
];

describe("HOTP (RFC 4226)", () => {
  it("reproduces the appendix D vectors", () => {
    RFC4226_HOTP.forEach((expected, counter) => expect(hotp(RFC4226_SECRET, counter)).toBe(expected));
  });
});

describe("TOTP (RFC 6238)", () => {
  it("reproduces the appendix B vectors for SHA-1, SHA-256 and SHA-512", () => {
    for (const v of RFC6238) {
      expect(totp(base32Encode(seed(20)), v.t * 1000, { digits: 8, algorithm: "sha1" })).toBe(v.sha1);
      expect(totp(base32Encode(seed(32)), v.t * 1000, { digits: 8, algorithm: "sha256" })).toBe(v.sha256);
      expect(totp(base32Encode(seed(64)), v.t * 1000, { digits: 8, algorithm: "sha512" })).toBe(v.sha512);
    }
  });

  it("accepts the previous and next step, refuses further drift", () => {
    const secretBase32 = base32Encode(seed(20));
    const now = 1111111111 * 1000;
    const at = (offsetSteps: number) => totp(secretBase32, now + offsetSteps * 30_000);
    expect(verifyTotp({ secretBase32, code: at(0), now })).toBe(Math.floor(1111111111 / 30));
    expect(verifyTotp({ secretBase32, code: at(-1), now })).toBe(Math.floor(1111111111 / 30) - 1);
    expect(verifyTotp({ secretBase32, code: at(1), now })).toBe(Math.floor(1111111111 / 30) + 1);
    expect(verifyTotp({ secretBase32, code: at(2), now })).toBeNull();
    expect(verifyTotp({ secretBase32, code: at(-2), now })).toBeNull();
  });

  it("never accepts a step at or below the last used one (no replay)", () => {
    const secretBase32 = base32Encode(seed(20));
    const now = 1111111111 * 1000;
    const step = Math.floor(1111111111 / 30);
    const code = totp(secretBase32, now);
    expect(verifyTotp({ secretBase32, code, now, lastUsedStep: step })).toBeNull();
    expect(verifyTotp({ secretBase32, code, now, lastUsedStep: step - 1 })).toBe(step);
    // The previous step's code is refused once the current one was used.
    expect(verifyTotp({ secretBase32, code: totp(secretBase32, now - 30_000), now, lastUsedStep: step })).toBeNull();
  });

  it("rejects malformed codes without computing anything", () => {
    const secretBase32 = base32Encode(seed(20));
    expect(verifyTotp({ secretBase32, code: "12345" })).toBeNull();
    expect(verifyTotp({ secretBase32, code: "12345a" })).toBeNull();
    expect(verifyTotp({ secretBase32, code: "" })).toBeNull();
  });
});

describe("secrets and recovery codes", () => {
  it("generates a 160-bit base32 secret", () => {
    const s = generateTotpSecret();
    expect(s).toMatch(/^[A-Z2-7]{32}$/);
    expect(base32Decode(s)).toHaveLength(20);
    expect(generateTotpSecret()).not.toBe(s);
  });

  it("generates readable recovery codes with a stable canonical form", () => {
    const code = generateRecoveryCode();
    expect(code).toMatch(/^[A-Z2-7]{5}-[A-Z2-7]{5}$/);
    expect(normalizeRecoveryCode(code.toLowerCase())).toBe(code.replace("-", ""));
    expect(normalizeRecoveryCode(" ab cd e-fghjk ")).toBe("ABCDEFGHJK");
  });
});
