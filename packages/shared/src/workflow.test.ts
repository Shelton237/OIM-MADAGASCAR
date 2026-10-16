import { describe, expect, it } from "vitest";
import {
  allowedTransitions,
  analysisBlockedStates,
  DEFAULT_WORKFLOW_CONFIG,
  defaultWorkflowConfig,
  isExportableState,
  planTransition,
  resolveWorkflowConfig,
  visibleStates,
  workflowConfigSchema,
} from "./workflow";
import { can, rolesOnProject, type AuthUser } from "./permissions";

/** The historical two-level circuit (what migration 0082 kept for existing projects). */
const cfg = resolveWorkflowConfig({ levels: 2 });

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
    expect(visibleStates(["country_analyst"])).toHaveLength(7);
    expect(visibleStates(["hq_reviewer"])).not.toContain("ingested");
    expect(visibleStates(["regional_reviewer"])).toEqual(visibleStates(["hq_reviewer"]));
    expect(visibleStates(["project_manager"]).sort()).toEqual(["published", "validated"]);
    expect(visibleStates(["administrator"])).toHaveLength(7);
  });
});

describe("three-level circuit (ADR-0025)", () => {
  const three = resolveWorkflowConfig();

  it("is the default of a project without stored configuration", () => {
    expect(three).toMatchObject({ levels: 3, fourEyes: true, regional: { mode: "in_platform" }, reports: { requireValidated: true } });
    expect(DEFAULT_WORKFLOW_CONFIG.levels).toBe(3);
    expect(defaultWorkflowConfig(2).transitions).toEqual(cfg.transitions);
    expect(resolveWorkflowConfig({ levels: 2 }).transitions.some((t) => t.to === "regional_review")).toBe(false);
  });

  it("passes a batch through mission, region and headquarters", () => {
    expect(planTransition(three, "under_review", "regional_review", ["country_analyst"]).ok).toBe(true);
    expect(planTransition(three, "under_review", "regional_review", ["hq_reviewer"]).ok).toBe(true);
    expect(planTransition(three, "under_review", "validated", ["hq_reviewer"])).toMatchObject({ code: "invalid_transition" });
    expect(planTransition(three, "regional_review", "validated", ["regional_reviewer"]).ok).toBe(true);
    expect(planTransition(three, "regional_review", "validated", ["hq_reviewer"])).toMatchObject({ code: "forbidden" });
    expect(planTransition(three, "regional_review", "rejected", ["regional_reviewer"])).toMatchObject({ code: "reason_required" });
    expect(planTransition(three, "validated", "published", ["project_manager"]).ok).toBe(true);
    expect(planTransition(three, "validated", "under_review", ["regional_reviewer"], "wrong period").ok).toBe(true);
  });

  it("applies the four-eyes rule to the transition that leaves under_review only", () => {
    const eyes = { actorId: "u1", submittedBy: "u1" };
    expect(planTransition(three, "under_review", "regional_review", ["country_analyst"], null, eyes)).toMatchObject({ code: "four_eyes" });
    expect(planTransition(three, "under_review", "rejected", ["country_analyst"], "dup", eyes)).toMatchObject({ code: "four_eyes" });
    expect(planTransition(three, "under_review", "regional_review", ["country_analyst"], null, { actorId: "u2", submittedBy: "u1" }).ok).toBe(true);
    expect(planTransition(three, "under_review", "regional_review", ["country_analyst"], null, { actorId: "u1", submittedBy: null }).ok).toBe(true);
    expect(planTransition(three, "regional_review", "validated", ["regional_reviewer"], null, eyes).ok).toBe(true);
    expect(allowedTransitions(three, "under_review", ["country_analyst"], eyes)).toEqual([]);
    expect(allowedTransitions(three, "under_review", ["country_analyst"], { actorId: "u2", submittedBy: "u1" }).map((t) => t.to).sort()).toEqual(["regional_review", "rejected"]);
    // Switched off by the project, or in the two-level circuit, the submitter may act.
    expect(planTransition({ ...three, fourEyes: false }, "under_review", "regional_review", ["country_analyst"], null, eyes).ok).toBe(true);
    expect(planTransition({ ...cfg, fourEyes: false }, "under_review", "validated", ["hq_reviewer"], null, eyes).ok).toBe(true);
  });

  it("keeps regional_review provisional and not exportable", () => {
    expect(isExportableState("regional_review", three)).toBe(false);
    expect(three.exportableStates).toEqual(["validated", "published"]);
  });

  it("blocks analysis on non-validated data unless the project allows it", () => {
    expect(analysisBlockedStates(["validated", "provisional", "regional_review"], three)).toEqual(["provisional", "regional_review"]);
    expect(analysisBlockedStates(["validated", "published"], three)).toEqual([]);
    expect(analysisBlockedStates(["provisional"], { ...three, reports: { requireValidated: false } })).toEqual([]);
    expect(analysisBlockedStates(["provisional"])).toEqual(["provisional"]);
  });

  it("accepts the options in the configuration schema, transitions defaulting to the level", () => {
    const parsed = workflowConfigSchema.parse({ levels: 2, exportableStates: ["validated"], regional: { mode: "external" }, reports: { requireValidated: false } });
    expect(parsed).toMatchObject({ levels: 2, fourEyes: true, regional: { mode: "external" }, reports: { requireValidated: false } });
    expect(resolveWorkflowConfig(parsed).transitions).toEqual(cfg.transitions);
    expect(workflowConfigSchema.safeParse({ levels: 4, exportableStates: [] }).success).toBe(false);
    expect(workflowConfigSchema.safeParse({ exportableStates: [], regional: { mode: "paper" } }).success).toBe(false);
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
  const u = (role: "country_analyst" | "hq_reviewer" | "regional_reviewer" | "project_manager"): AuthUser => ({
    id: "u",
    countryId: "c1",
    status: "active",
    memberships: [{ projectId: "p1", role }],
  });
  it("applies the matrix", () => {
    expect(can(u("hq_reviewer"), "dataset:transition", P)).toBe(true);
    expect(can(u("regional_reviewer"), "dataset:transition", P)).toBe(true);
    expect(can(u("regional_reviewer"), "comment:write", P)).toBe(true);
    expect(can(u("regional_reviewer"), "dataset:manage", P)).toBe(false);
    expect(can(u("regional_reviewer"), "workflow:configure", P)).toBe(false);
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
