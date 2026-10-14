import { describe, expect, it } from "vitest";
import { ApiError, NetworkError, TimeoutError } from "@/features/shell/lib/api";
import { adminErrorMessage, adminFieldErrors, issueFor, unclaimedIssues } from "./errors";

const t = (key: string) => `adm.errors.${key}`;
const invalid = (details: unknown) => new ApiError(422, "validation_failed", "Invalid input", details);

describe("adminErrorMessage", () => {
  it("keeps known codes, falls back to generic, and reads connection failures as unreachable", () => {
    expect(adminErrorMessage(t, new ApiError(409, "conflict", "x"))).toBe("adm.errors.conflict");
    expect(adminErrorMessage(t, new ApiError(500, "boom", "x"))).toBe("adm.errors.generic");
    expect(adminErrorMessage(t, new TimeoutError(20_000))).toBe("adm.errors.network");
    expect(adminErrorMessage(t, new NetworkError(true))).toBe("adm.errors.network");
  });
});

describe("adminFieldErrors", () => {
  it("keys the issues of a validation_failed answer by dotted path", () => {
    const error = invalid([
      { path: ["rule", "days"], message: "Too big" },
      { path: ["email"], message: "Invalid email" },
      { path: ["email"], message: "Second issue on the same field" },
      { path: ["recipients", 0, "address"], message: "Invalid email" },
    ]);
    expect(adminFieldErrors(error)).toEqual({ "rule.days": "Too big", email: "Invalid email", "recipients.0.address": "Invalid email" });
  });

  it("removes a body prefix", () => {
    expect(adminFieldErrors(invalid([{ path: ["normalisation", "place", "siteField"], message: "Too long" }]), "normalisation")).toEqual({ "place.siteField": "Too long" });
  });

  it("returns nothing for other errors or other detail shapes", () => {
    expect(adminFieldErrors(new ApiError(409, "conflict", "x", [{ path: ["code"], message: "dup" }]))).toEqual({});
    expect(adminFieldErrors(invalid({ invalidMentions: ["u1"] }))).toEqual({});
    expect(adminFieldErrors(invalid([{ message: "no path" }, null]))).toEqual({});
    expect(adminFieldErrors(new TimeoutError(10))).toEqual({});
  });
});

describe("issueFor and unclaimedIssues", () => {
  const issues = { "rule.windowDays": "Too big", "recipients.1.address": "Invalid email", countryId: "Unknown" };

  it("finds the first issue under any of the keys, in order", () => {
    expect(issueFor(issues, ["rule.days", "rule.windowDays"])).toEqual({ path: "rule.windowDays", message: "Too big" });
    expect(issueFor(issues, ["recipients"])).toEqual({ path: "recipients.1.address", message: "Invalid email" });
    expect(issueFor(issues, ["name"])).toBeNull();
    // A key only matches whole segments: "rule.day" is not "rule.days".
    expect(issueFor({ "rule.days": "x" }, ["rule.day"])).toBeNull();
  });

  it("lists what no control claims", () => {
    expect(unclaimedIssues(issues, ["rule.windowDays", "recipients"])).toEqual([["countryId", "Unknown"]]);
  });
});
