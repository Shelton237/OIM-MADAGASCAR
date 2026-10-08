import { describe, expect, it } from "vitest";
import { categoryOf, diffValues, entityName, shortId, shortValue } from "./format";

describe("audit format helpers", () => {
  it("keeps only the changed fields and drops technical noise", () => {
    expect(diffValues({ name: "a", role: "x" }, { name: "b", role: "x" })).toEqual([{ key: "name", from: "a", to: "b" }]);
    expect(diffValues(null, { mfaPending: false })).toEqual([]);
    expect(diffValues(null, { email: "a@b.c" })).toEqual([{ key: "email", from: null, to: "a@b.c" }]);
  });

  it("truncates long values and shortens identifiers", () => {
    expect(shortValue("x".repeat(60), 10)).toHaveLength(10);
    expect(shortId("12345678-9abc")).toBe("12345678");
    expect(shortId(null)).toBeNull();
  });

  it("finds a readable name in the recorded values", () => {
    expect(entityName(null, { email: "u@x.org", name: "U" })).toBe("u@x.org");
    expect(entityName({ title: "Rapport" }, null)).toBe("Rapport");
    expect(entityName(null, { count: 2 })).toBeNull();
  });

  it("groups known and prefixed actions into categories", () => {
    expect(categoryOf("auth.login")).toBe("auth");
    expect(categoryOf("threshold.something_new")).toBe("alerts");
    expect(categoryOf("zzz.unknown")).toBe("other");
  });
});
