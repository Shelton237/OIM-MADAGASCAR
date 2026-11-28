import { describe, expect, it } from "vitest";
import { HUB_GROUPS } from "@/features/admin/AdminHub";
import { ADMIN_SECTIONS } from "@/features/admin/sections";
import { ADMIN, ANALYST } from "@/test-utils/users";
import { SIDE_NAV, isSideActive, visibleSideNav, type SideEntry } from "./nav";

const entry = (key: SideEntry["key"]) => SIDE_NAV.find((e) => e.key === key) as SideEntry;

describe("side navigation of wide screens", () => {
  it("lists the same nine entries, in the order of the reference mock-ups", () => {
    expect(SIDE_NAV.map((e) => e.key)).toEqual(["home", "projects", "dashboard", "map", "flows", "data", "validation", "reports", "admin"]);
    expect(visibleSideNav(ADMIN).map((e) => e.key)).toEqual(SIDE_NAV.map((e) => e.key));
  });

  it("hides the administration from a user without any administration right", () => {
    const keys = visibleSideNav(ANALYST).map((e) => e.key);
    expect(keys).toContain("home");
    expect(keys).toContain("projects");
    expect(keys).not.toContain("admin");
  });

  it("highlights one entry per screen, the health survey under flows and analyses", () => {
    expect(isSideActive(entry("dashboard"), "/")).toBe(true);
    expect(isSideActive(entry("dashboard"), "/home")).toBe(false);
    expect(isSideActive(entry("flows"), "/fmp")).toBe(true);
    expect(isSideActive(entry("flows"), "/fms")).toBe(true);
    expect(isSideActive(entry("projects"), "/projects/abc")).toBe(true);
    expect(isSideActive(entry("admin"), "/admin/users")).toBe(true);
  });
});

describe("administration hub", () => {
  const cards = HUB_GROUPS.flatMap((g) => g.cards);

  it("offers every administration section as a card, with the same route and the same rights", () => {
    for (const section of ADMIN_SECTIONS) {
      if (section.href === "/admin") continue;
      const card = cards.find((c) => c.href === section.href);
      expect(card, section.key).toBeDefined();
      expect([...(card?.anyOf ?? [])].sort()).toEqual([...section.anyOf].sort());
    }
  });
});
