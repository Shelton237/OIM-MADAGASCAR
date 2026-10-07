import { describe, expect, it } from "vitest";
import { accessibleProjectIds, can, type AuthUser } from "./permissions";

const MG = "country-mg";
const HIV = { id: "p-hiv", countryId: MG };
const MPOX = { id: "p-mpox", countryId: MG };

const user = (memberships: AuthUser["memberships"], extra: Partial<AuthUser> = {}): AuthUser => ({
  id: "u1",
  countryId: MG,
  status: "active",
  memberships,
  ...extra,
});

describe("can()", () => {
  it("denies a user with no membership on the project", () => {
    const u = user([{ projectId: MPOX.id, role: "country_analyst" }]);
    expect(can(u, "data:read", HIV)).toBe(false);
    expect(can(u, "data:read", MPOX)).toBe(true);
  });

  it("denies everything to anonymous and disabled users", () => {
    expect(can(null, "data:read", HIV)).toBe(false);
    const disabled = user([{ projectId: HIV.id, role: "project_manager" }], { status: "disabled" });
    expect(can(disabled, "data:read", HIV)).toBe(false);
  });

  it("is additive on the same project", () => {
    const u = user([
      { projectId: HIV.id, role: "country_analyst" },
      { projectId: HIV.id, role: "hq_reviewer" },
    ]);
    expect(can(u, "data:edit", HIV)).toBe(true);
    expect(can(u, "data:validate", HIV)).toBe(true);
  });

  it("does not inherit across projects", () => {
    const u = user([{ projectId: HIV.id, role: "project_manager" }]);
    expect(can(u, "project:manage_members", HIV)).toBe(true);
    expect(can(u, "project:manage_members", MPOX)).toBe(false);
  });

  it("limits roles to their matrix", () => {
    const rev = user([{ projectId: HIV.id, role: "hq_reviewer" }]);
    expect(can(rev, "data:validate", HIV)).toBe(true);
    expect(can(rev, "data:edit", HIV)).toBe(false);
    expect(can(rev, "threshold:manage", HIV)).toBe(false);
  });

  it("restricts country-bound roles to their own country", () => {
    const other = { id: "p-x", countryId: "country-other" };
    expect(can(user([{ projectId: other.id, role: "country_analyst" }]), "data:read", other)).toBe(false);
    expect(can(user([{ projectId: other.id, role: "hq_reviewer" }]), "data:read", other)).toBe(true);
  });

  it("reserves global actions to administrators", () => {
    const pm = user([{ projectId: HIV.id, role: "project_manager" }]);
    expect(can(pm, "user:manage")).toBe(false);
    expect(can(pm, "project:create")).toBe(false);
    const admin = user([{ projectId: null, role: "administrator" }]);
    expect(can(admin, "user:manage")).toBe(true);
    expect(can(admin, "data:validate", MPOX)).toBe(true);
  });

  it("does not treat a project-scoped administrator membership as admin", () => {
    const u = user([{ projectId: HIV.id, role: "administrator" }]);
    expect(can(u, "user:manage")).toBe(false);
    expect(can(u, "data:read", HIV)).toBe(false);
  });

  it("denies project actions without a project", () => {
    expect(can(user([{ projectId: HIV.id, role: "project_manager" }]), "data:read")).toBe(false);
  });
});

describe("accessibleProjectIds()", () => {
  it("lists only granted projects", () => {
    const u = user([
      { projectId: HIV.id, role: "hq_reviewer" },
      { projectId: MPOX.id, role: "country_analyst" },
    ]);
    expect(accessibleProjectIds(u, "data:validate")).toEqual([HIV.id]);
    expect((accessibleProjectIds(u, "data:read") as string[]).sort()).toEqual([HIV.id, MPOX.id].sort());
  });
  it("returns all for administrators", () => {
    expect(accessibleProjectIds(user([{ projectId: null, role: "administrator" }]), "data:read")).toBe("all");
  });
});
