import { describe, expect, it } from "vitest";
import { DEFAULT_AUTH_POLICY, checkPassword } from "./password";

describe("checkPassword", () => {
  it("accepts a compliant password", () => {
    expect(checkPassword("Correct-Horse-9-Battery", DEFAULT_AUTH_POLICY)).toEqual([]);
  });
  it("reports each violated rule", () => {
    expect(checkPassword("short", DEFAULT_AUTH_POLICY)).toEqual(
      expect.arrayContaining(["too_short", "no_upper", "no_digit", "no_symbol"]),
    );
  });
  it("honours a relaxed policy", () => {
    const p = { ...DEFAULT_AUTH_POLICY, passwordMinLength: 8, passwordRequireSymbol: false };
    expect(checkPassword("Abcdefg1", p)).toEqual([]);
  });
  it("rejects passwords containing the account name", () => {
    expect(checkPassword("Jeanrakoto-12345", DEFAULT_AUTH_POLICY, { email: "jeanrakoto@example.org" })).toContain(
      "contains_identity",
    );
  });
});
