import { describe, expect, it } from "vitest";
import { getDataProtectionEnv } from "./env";
import { RETENTION_DEFAULTS, retentionDefaults } from "./retention";

describe("retention defaults from the environment (ADR-0027)", () => {
  it("minimises raw payloads after 24 months unless the deployment says otherwise", () => {
    expect(retentionDefaults({})).toEqual({ ...RETENTION_DEFAULTS, rawPayloadMonths: 24 });
    expect(retentionDefaults({ RETENTION_RAW_PAYLOAD_MONTHS_DEFAULT: "" }).rawPayloadMonths).toBe(24);
    expect(retentionDefaults({ RETENTION_RAW_PAYLOAD_MONTHS_DEFAULT: "36" }).rawPayloadMonths).toBe(36);
  });
  it("treats 0 as keep (no minimisation by default)", () => {
    expect(retentionDefaults({ RETENTION_RAW_PAYLOAD_MONTHS_DEFAULT: "0" }).rawPayloadMonths).toBeNull();
  });
  it("refuses values outside the range or not numeric, naming the variable", () => {
    for (const bad of ["-1", "241", "abc", "1.5"]) {
      expect(() => retentionDefaults({ RETENTION_RAW_PAYLOAD_MONTHS_DEFAULT: bad })).toThrow(/RETENTION_RAW_PAYLOAD_MONTHS_DEFAULT/);
    }
  });
  it("validates the inbox fallback life alongside", () => {
    expect(getDataProtectionEnv({}).INBOX_FALLBACK_TTL_HOURS).toBe(48);
    expect(getDataProtectionEnv({ INBOX_FALLBACK_TTL_HOURS: "24" }).INBOX_FALLBACK_TTL_HOURS).toBe(24);
    expect(() => getDataProtectionEnv({ INBOX_FALLBACK_TTL_HOURS: "169" })).toThrow(/INBOX_FALLBACK_TTL_HOURS/);
  });
});
