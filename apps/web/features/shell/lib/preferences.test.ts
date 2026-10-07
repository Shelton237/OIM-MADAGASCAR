import { describe, expect, it } from "vitest";
import { ADMIN, ANALYST } from "@/test-utils/users";
import { visibleNav } from "../nav";
import { applyTheme, effectiveTheme, safeNextPath } from "./preferences";

describe("safeNextPath", () => {
  it.each([
    ["/admin/users", "/admin/users"],
    ["/admin?x=1", "/admin?x=1"],
    ["//evil.example", "/"],
    ["https://evil.example", "/"],
    ["/\\evil", "/"],
    ["/login", "/"],
    ["/api/core/users", "/"],
    ["", "/"],
    [undefined, "/"],
  ])("%s -> %s", (input, expected) => {
    expect(safeNextPath(input as string | undefined)).toBe(expected);
  });
});

describe("theme", () => {
  it("applies and remembers an explicit choice", () => {
    applyTheme("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.cookie).toContain("mdp_theme=dark");
    expect(effectiveTheme()).toBe("dark");
    delete document.documentElement.dataset.theme;
  });
});

describe("navigation entries", () => {
  it("show administration only to users holding an administration right", () => {
    expect(visibleNav(ADMIN).map((i) => i.key)).toContain("admin");
    expect(visibleNav(ANALYST).map((i) => i.key)).not.toContain("admin");
    expect(visibleNav(ANALYST).map((i) => i.key)).toEqual(expect.arrayContaining(["dashboard", "validation", "reports"]));
  });
});
