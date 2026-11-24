import { describe, expect, it } from "vitest";
import { dhis2ConfigSchema } from "../src/export/connectors/dhis2";
import type { Excluded, ExportPoint, MappingConfig } from "../src/export/points";
import { preflightFromConfigIssues, preflightOffline, preflightRefusal, type PreflightInput } from "../src/export/preflight";
import { PERIOD } from "./fixtures";

/** Offline preflight (MDH-06): pure function, synthetic identifiers only. */

const NOW = new Date("2026-01-12T08:00:00Z");
const mapping = (targetElement: string, targetOptions: Record<string, string> = {}): MappingConfig => ({
  indicatorCode: `ind_${targetElement}`,
  targetElement,
  targetOptions,
  transform: { scale: 1, integer: true },
  enabled: true,
});
const point = (element: string, unit: string, value = 10): ExportPoint => ({
  indicatorCode: `ind_${element}`,
  unitCode: `U-${unit}`,
  element,
  unit,
  period: "2026W2",
  value,
  options: {},
  pointKey: `${element}|${unit}|2026W2|{}`,
  valueHash: "h",
});
const dhis2 = (over: Record<string, unknown> = {}) => dhis2ConfigSchema.parse({ baseUrl: "https://dhis2.example.test", username: "svc", ...over });

function input(over: Partial<PreflightInput> = {}): PreflightInput {
  return {
    period: PERIOD,
    periodType: "weekly",
    trigger: "manual",
    schedule: null,
    liveEnabled: true,
    projectScoped: true,
    secretSet: true,
    mappings: [mapping("DEarrivals1")],
    points: [point("DEarrivals1", "OUanalaman1")],
    excluded: [],
    toRetract: 0,
    dhis2: dhis2(),
    now: NOW,
    ...over,
  };
}
const codes = (r: ReturnType<typeof preflightOffline>) => r.checks.map((c) => `${c.code}:${c.severity}`);

describe("offline preflight (MDH-06)", () => {
  it("passes a clean DHIS2 export with no check at all", () => {
    expect(preflightOffline(input())).toEqual({ level: "offline", checkedAt: NOW.toISOString(), blocking: 0, warnings: 0, checks: [] });
  });

  it("blocks malformed identifiers, free option keys and a missing credential (P-OFF-02/03/04)", () => {
    const r = preflightOffline(
      input({
        secretSet: false,
        mappings: [mapping("DE1"), mapping("DEwomen0001", { categoryOptionCombo: "C1", note: "x" })],
        points: [point("DE1", "OU-1")],
      }),
    );
    expect(codes(r)).toEqual(["P-OFF-02:blocking", "P-OFF-03:blocking", "P-OFF-04:blocking"]);
    const uid = r.checks.find((c) => c.code === "P-OFF-03")!;
    expect(uid).toMatchObject({ messageKey: "adm.export.preflight.P-OFF-03", params: { count: 3 } });
    expect(uid.detail).toEqual(["dataElement:DE1", "categoryOptionCombo:C1", "orgUnit:OU-1"]);
    expect(r.blocking).toBe(3);
  });

  it("blocks a period or a schedule that does not match the target's period type (P-OFF-06/07)", () => {
    const month = { start: "2026-01-01", end: "2026-01-31" };
    expect(codes(preflightOffline(input({ period: month })))).toEqual(["P-OFF-06:blocking"]);
    const schedule = { frequency: "weekly" as const, hour: 2, minute: 0, periodType: "monthly" as const };
    expect(codes(preflightOffline(input({ trigger: "scheduled", schedule })))).toEqual(["P-OFF-07:blocking"]);
    // The schedule only matters for a scheduled target.
    expect(codes(preflightOffline(input({ trigger: "manual", schedule })))).toEqual([]);
  });

  it("reports collisions, untransmitted values and live sends that are not enabled (P-OFF-05/09/10/11/12)", () => {
    const excluded: Excluded[] = [
      { indicatorCode: "a", unitCode: "U1", reason: "target_conflict" },
      { indicatorCode: "b", unitCode: "U1", reason: "target_conflict" },
      { indicatorCode: "c", unitCode: "U1", reason: "no_mapping" },
      { indicatorCode: "a", unitCode: "U2", reason: "unit_not_mapped" },
      { indicatorCode: "b", unitCode: "U2", reason: "unit_not_mapped" },
      { indicatorCode: "a", unitCode: "U3", reason: "suppressed" },
    ];
    const r = preflightOffline(input({ excluded, liveEnabled: false }));
    expect(codes(r)).toEqual(["P-OFF-05:blocking", "P-OFF-09:blocking", "P-OFF-10:warning", "P-OFF-11:warning", "P-OFF-12:info"]);
    expect(r.checks.find((c) => c.code === "P-OFF-11")).toMatchObject({ params: { count: 1 }, detail: ["U2"] });
    expect(r).toMatchObject({ blocking: 2, warnings: 2 });
    // No unit mapped at all: nothing would be sent, the check blocks.
    expect(codes(preflightOffline(input({ points: [], excluded: [excluded[3]!] })))).toEqual(["P-OFF-11:blocking"]);
  });

  it("blocks a pending remote deletion without a recorded decision (P-OFF-13/14)", () => {
    expect(codes(preflightOffline(input({ toRetract: 2 })))).toEqual([]); // retractRemoved false: nothing is deleted
    expect(codes(preflightOffline(input({ dhis2: dhis2({ retractRemoved: true }) })))).toEqual(["P-OFF-13:warning"]);
    expect(codes(preflightOffline(input({ dhis2: dhis2({ retractRemoved: true }), toRetract: 2 })))).toEqual(["P-OFF-13:blocking"]);
    const decided = preflightOffline(input({ dhis2: dhis2({ retractRemoved: true, retractDecisionRef: "EXT-08 synthetic" }), toRetract: 2 }));
    expect(codes(decided)).toEqual(["P-OFF-14:warning"]);
    expect(decided.checks[0]!.params).toEqual({ count: 2, decision: "EXT-08 synthetic" });
  });

  it("warns about shared targets, exponent values and large sends (P-OFF-17/18/19)", () => {
    const many = Array.from({ length: 5 }, (_, i) => point("DEarrivals1", `OUunit0000${i}`));
    const r = preflightOffline(input({ projectScoped: false, dhis2: dhis2({ maxValuesPerRequest: 2 }), points: [...many, point("DEarrivals1", "OUbigvalue1", 1e21)] }));
    expect(codes(r)).toEqual(["P-OFF-17:warning", "P-OFF-18:warning", "P-OFF-19:info"]);
    expect(r.checks.find((c) => c.code === "P-OFF-19")!.params).toEqual({ count: 6, requests: 3 });
  });

  it("keeps fictitious identifiers away from real instances (P-OFF-20)", () => {
    const fict = { mappings: [mapping("FICTde00001")], points: [point("FICTde00001", "FICTou00001")] };
    const r = preflightOffline(input(fict));
    expect(codes(r)).toEqual(["P-OFF-20:blocking"]);
    expect(r.checks[0]!.detail).toEqual(["FICTde00001", "FICTou00001"]);
    expect(codes(preflightOffline(input({ ...fict, dhis2: dhis2({ instance: "laboratory" }) })))).toEqual(["P-OFF-20:blocking"]);
    expect(codes(preflightOffline(input({ ...fict, dhis2: dhis2({ instance: "fictitious" }) })))).toEqual([]);
  });

  it("applies no DHIS2 rule to other connectors", () => {
    const r = preflightOffline(input({ dhis2: undefined, periodType: undefined, secretSet: false, mappings: [mapping("arrivals")], points: [point("arrivals", "=HYPERLINK(1)")] }));
    expect(r.checks).toEqual([]);
  });

  it("turns a stored configuration the schema rejects into blocking checks", () => {
    const parsed = dhis2ConfigSchema.safeParse({ baseUrl: "https://dhis2.example.test", username: "svc", importStrategy: "CREATE" });
    expect(parsed.success).toBe(false);
    const r = preflightFromConfigIssues(parsed.error!.issues.map((i) => ({ path: i.path, message: i.message })), NOW);
    expect(r.checks.map((c) => c.code).sort()).toEqual(["P-OFF-15"]);
    expect(preflightRefusal(r)).toBe("Preflight: 1 blocking check(s) (P-OFF-15): nothing was sent");
  });
});
