import { describe, expect, it } from "vitest";
import {
  base32Decode,
  base32Encode,
  holdsMfaRequiredRole,
  mfaObligation,
  mfaVerifyInputSchema,
  otpauthUrl,
  parseMfaRequiredRoles,
  recoveryCodeSchema,
  totpCodeSchema,
} from "./mfa";

describe("parseMfaRequiredRoles", () => {
  it("keeps known roles only and ignores names of a later version", () => {
    // Names unknown to the running version are ignored, so an operator may list a role before it ships.
    expect(parseMfaRequiredRoles("administrator, future_role ,hq_reviewer,,unknown")).toEqual(["administrator", "hq_reviewer"]);
    expect(parseMfaRequiredRoles("administrator,future_role", ["administrator", "future_role"])).toEqual(["administrator", "future_role"]);
    expect(parseMfaRequiredRoles("")).toEqual([]);
    expect(parseMfaRequiredRoles(undefined)).toEqual([]);
  });
});

describe("mfaObligation", () => {
  const user = { memberships: [{ projectId: null, role: "administrator" as const }] };
  const analyst = { memberships: [{ projectId: "p", role: "country_analyst" as const }] };
  const now = new Date("2026-11-01T10:00:00Z");

  it("is none when the factor is enrolled or the role is not required", () => {
    expect(mfaObligation({ user, mfaEnabled: true, graceStartedAt: null, requiredRoles: ["administrator"], graceDays: 7, now })).toEqual({ status: "none" });
    expect(mfaObligation({ user: analyst, mfaEnabled: false, graceStartedAt: null, requiredRoles: ["administrator"], graceDays: 7, now })).toEqual({
      status: "none",
    });
    expect(holdsMfaRequiredRole(analyst, [])).toBe(false);
  });

  it("grants a grace period from the first sign-in, then blocks", () => {
    const fresh = mfaObligation({ user, mfaEnabled: false, graceStartedAt: null, requiredRoles: ["administrator"], graceDays: 7, now });
    expect(fresh.status).toBe("grace");
    const started = new Date(now.getTime() - 3 * 86_400_000);
    const inGrace = mfaObligation({ user, mfaEnabled: false, graceStartedAt: started, requiredRoles: ["administrator"], graceDays: 7, now });
    expect(inGrace).toEqual({ status: "grace", graceEndsAt: new Date(started.getTime() + 7 * 86_400_000) });
    const old = new Date(now.getTime() - 8 * 86_400_000);
    expect(mfaObligation({ user, mfaEnabled: false, graceStartedAt: old, requiredRoles: ["administrator"], graceDays: 7, now }).status).toBe("blocked");
    // Zero days of grace: blocked as soon as the period has started.
    expect(mfaObligation({ user, mfaEnabled: false, graceStartedAt: now, requiredRoles: ["administrator"], graceDays: 0, now }).status).toBe("blocked");
  });
});

describe("base32", () => {
  it("round-trips the RFC 4648 vectors without padding", () => {
    const enc = (s: string) => base32Encode(new TextEncoder().encode(s));
    expect(enc("")).toBe("");
    expect(enc("f")).toBe("MY");
    expect(enc("fo")).toBe("MZXQ");
    expect(enc("foo")).toBe("MZXW6");
    expect(enc("foobar")).toBe("MZXW6YTBOI");
    expect(new TextDecoder().decode(base32Decode("mzxw 6ytb-oi=="))).toBe("foobar");
    expect(() => base32Decode("MZ1")).toThrow();
  });
});

describe("otpauthUrl", () => {
  it("encodes issuer and account and carries the TOTP parameters", () => {
    const url = otpauthUrl({ issuer: "MDP: test", account: "ana@example.org", secretBase32: "JBSWY3DPEHPK3PXP" });
    expect(url.startsWith("otpauth://totp/MDP%20test:ana%40example.org?")).toBe(true);
    const q = new URL(url).searchParams;
    expect(q.get("secret")).toBe("JBSWY3DPEHPK3PXP");
    expect(q.get("issuer")).toBe("MDP test");
    expect(q.get("algorithm")).toBe("SHA1");
    expect(q.get("digits")).toBe("6");
    expect(q.get("period")).toBe("30");
  });
});

describe("input schemas", () => {
  it("normalises codes and requires exactly one factor input", () => {
    expect(totpCodeSchema.parse("123 456")).toBe("123456");
    expect(totpCodeSchema.safeParse("12345").success).toBe(false);
    expect(recoveryCodeSchema.parse("abcde-fghjk")).toBe("ABCDEFGHJK");
    expect(mfaVerifyInputSchema.safeParse({ code: "123456" }).success).toBe(true);
    expect(mfaVerifyInputSchema.safeParse({ code: "123456", recoveryCode: "ABCDEFGHJK" }).success).toBe(false);
    expect(mfaVerifyInputSchema.safeParse({}).success).toBe(false);
  });
});
