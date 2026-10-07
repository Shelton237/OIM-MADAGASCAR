import { describe, expect, it } from "vitest";
import {
  allowedTransitions,
  DEFAULT_WORKFLOW_CONFIG,
  isExportableState,
  planTransition,
  resolveWorkflowConfig,
  visibleStates,
  workflowConfigSchema,
} from "./workflow";
import { can, rolesOnProject, type AuthUser } from "./permissions";

const cfg = resolveWorkflowConfig();

describe("planTransition", () => {
  it("follows the SRS 6.2 defaults", () => {
    expect(planTransition(cfg, "ingested", "provisional", ["country_analyst"]).ok).toBe(true);
    expect(planTransition(cfg, "provisional", "under_review", ["country_analyst"]).ok).toBe(true);
    expect(planTransition(cfg, "under_review", "validated", ["hq_reviewer"]).ok).toBe(true);
    expect(planTransition(cfg, "validated", "published", ["project_manager"]).ok).toBe(true);
  });

  it("refuses transitions that are not configured", () => {
    for (const [from, to] of [
      ["ingested", "validated"],
      ["provisional", "published"],
      ["published", "validated"],
      ["rejected", "validated"],
    ] as const) {
      const r = planTransition(cfg, from, to, ["hq_reviewer", "country_analyst", "project_manager", "administrator"]);
      expect(r).toMatchObject({ ok: false, code: "invalid_transition" });
    }
  });

  it("refuses an insufficient role, including the administrator by default", () => {
    expect(planTransition(cfg, "under_review", "validated", ["country_analyst"])).toMatchObject({ ok: false, code: "forbidden" });
    expect(planTransition(cfg, "under_review", "validated", ["administrator"])).toMatchObject({ ok: false, code: "forbidden" });
  });

  it("is additive over roles", () => {
    expect(planTransition(cfg, "under_review", "validated", ["country_analyst", "hq_reviewer"]).ok).toBe(true);
  });

  it("requires a reason for rejection and reopening", () => {
    expect(planTransition(cfg, "under_review", "rejected", ["hq_reviewer"])).toMatchObject({ ok: false, code: "reason_required" });
    expect(planTransition(cfg, "under_review", "rejected", ["hq_reviewer"], "   ")).toMatchObject({ ok: false, code: "reason_required" });
    expect(planTransition(cfg, "under_review", "rejected", ["hq_reviewer"], "wrong period").ok).toBe(true);
    expect(planTransition(cfg, "published", "under_review", ["country_analyst"])).toMatchObject({ code: "reason_required" });
  });

  it("honours a per-project configuration (delegation to the administrator)", () => {
    const custom = resolveWorkflowConfig({
      transitions: [{ from: "under_review", to: "validated", roles: ["administrator"], requireReason: false }],
    });
    expect(planTransition(custom, "under_review", "validated", ["administrator"]).ok).toBe(true);
    expect(planTransition(custom, "under_review", "validated", ["hq_reviewer"])).toMatchObject({ code: "forbidden" });
    expect(planTransition(custom, "ingested", "provisional", ["country_analyst"])).toMatchObject({ code: "invalid_transition" });
  });
});

describe("allowedTransitions", () => {
  it("lists only what the roles may do", () => {
    expect(allowedTransitions(cfg, "under_review", ["hq_reviewer"]).map((t) => t.to).sort()).toEqual(["rejected", "validated"]);
    expect(allowedTransitions(cfg, "under_review", ["country_analyst"])).toEqual([]);
  });
});

describe("exportable states (R-VW-4)", () => {
  it("defaults to validated and published", () => {
    expect(isExportableState("validated")).toBe(true);
    expect(isExportableState("published")).toBe(true);
    for (const s of ["ingested", "provisional", "under_review", "rejected"] as const) expect(isExportableState(s)).toBe(false);
  });
  it("is configurable", () => {
    expect(isExportableState("provisional", { exportableStates: ["provisional"] })).toBe(true);
    expect(isExportableState("validated", { exportableStates: [] })).toBe(false);
  });
});

describe("visibility (SRS 6.2)", () => {
  it("restricts states per role", () => {
    expect(visibleStates(["country_analyst"])).toHaveLength(6);
    expect(visibleStates(["hq_reviewer"])).not.toContain("ingested");
    expect(visibleStates(["project_manager"]).sort()).toEqual(["published", "validated"]);
    expect(visibleStates(["administrator"])).toHaveLength(6);
  });
});

describe("workflowConfigSchema", () => {
  it("rejects duplicates, self loops and unknown roles", () => {
    const t = { from: "provisional", to: "under_review", roles: ["country_analyst"], requireReason: false };
    expect(workflowConfigSchema.safeParse({ transitions: [t, t], exportableStates: [] }).success).toBe(false);
    expect(workflowConfigSchema.safeParse({ transitions: [{ ...t, to: "provisional" }], exportableStates: [] }).success).toBe(false);
    expect(workflowConfigSchema.safeParse({ transitions: [{ ...t, roles: ["root"] }], exportableStates: [] }).success).toBe(false);
    expect(workflowConfigSchema.safeParse(DEFAULT_WORKFLOW_CONFIG).success).toBe(true);
  });
});

describe("new permission actions", () => {
  const P = { id: "p1", countryId: "c1" };
  const u = (role: "country_analyst" | "hq_reviewer" | "project_manager"): AuthUser => ({
    id: "u",
    countryId: "c1",
    status: "active",
    memberships: [{ projectId: "p1", role }],
  });
  it("applies the matrix", () => {
    expect(can(u("hq_reviewer"), "dataset:transition", P)).toBe(true);
    expect(can(u("hq_reviewer"), "dataset:manage", P)).toBe(false);
    expect(can(u("country_analyst"), "workflow:configure", P)).toBe(false);
    expect(can(u("project_manager"), "workflow:configure", P)).toBe(true);
    expect(can(u("project_manager"), "comment:write", { id: "other", countryId: "c1" })).toBe(false);
  });
  it("computes effective roles, country-bound", () => {
    expect(rolesOnProject(u("hq_reviewer"), P)).toEqual(["hq_reviewer"]);
    expect(rolesOnProject(u("country_analyst"), { id: "p1", countryId: "other" })).toEqual([]);
  });
});
