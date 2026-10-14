import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import {
  createThresholdSchema,
  filterNodeSchema,
  indicatorDefinitionSchema,
  updateIndicatorSchema,
  updateThresholdSchema,
  classificationSchema,
} from "@mdp/shared";
import { buildLegend, classOf, largestRemainder } from "../src/classify";
import { compileFilter } from "../src/filter";
import { renderAlertEmail } from "../src/notify";
import { addDays, diffDays, enumeratePeriods, periodEnd, periodStart, resolveRange, todayInZone } from "../src/periods";
import { evaluateRule } from "../src/rules";
import { safeCell, toCsv } from "../src/export";
import { leastAdvancedState, suppressValues } from "../src/providers";
import { parseFieldsParam } from "../src/contract";
import type { Executor } from "@mdp/db";
import { clearFactCache, inflightFactQueries, queryFacts, type FactQuery } from "../src/facts";
import type { IndicatorRecord } from "../src/indicators";
import { FEED_SOURCE } from "../src/source";

const dialect = new PgDialect();

describe("periods", () => {
  it("computes ISO weeks and months without time-zone drift", () => {
    expect(periodStart("2026-03-01", "week")).toBe("2026-02-23"); // a Sunday belongs to the week of the Monday before
    expect(periodStart("2026-03-02", "week")).toBe("2026-03-02");
    expect(periodStart("2026-03-31", "month")).toBe("2026-03-01");
    expect(periodEnd("2026-02-01", "month")).toBe("2026-02-28");
    expect(periodEnd("2026-03-02", "week")).toBe("2026-03-08");
    expect(addDays("2026-02-27", 3)).toBe("2026-03-02");
    expect(diffDays("2026-03-10", "2026-03-01")).toBe(9);
  });
  it("resolves relative periods and enumerates gaps", () => {
    expect(resolveRange({ lastDays: 7 }, "2026-03-20")).toEqual({ from: "2026-03-14", to: "2026-03-20" });
    expect(resolveRange({ from: "2026-01-01" }, "2026-03-20")).toEqual({ from: "2026-01-01", to: null });
    expect(enumeratePeriods("2026-01-15", "2026-04-02", "month")).toEqual(["2026-01-01", "2026-02-01", "2026-03-01", "2026-04-01"]);
    expect(enumeratePeriods("2026-03-02", "2026-03-20", "week")).toHaveLength(3);
    expect(todayInZone(new Date("2026-03-20T22:30:00Z"))).toBe("2026-03-21"); // UTC+3
  });
});

describe("threshold rules (R-AL-2)", () => {
  const rel = { type: "relative" as const, percent: 50, days: 7, minCurrent: 3, zeroBaselineValue: null };
  it("absolute: strict and inclusive operators", () => {
    const rule = { type: "absolute" as const, operator: "gt" as const, value: 10, windowDays: 1 };
    expect(evaluateRule(rule, 10, null).breached).toBe(false);
    expect(evaluateRule(rule, 11, null).breached).toBe(true);
    expect(evaluateRule({ ...rule, operator: "gte" }, 10, null).breached).toBe(true);
    expect(evaluateRule(rule, null, null).breached).toBe(false);
    expect(evaluateRule(rule, 11, null, { value: 20 }).breached).toBe(false);
  });
  it("relative: rise over the preceding window", () => {
    expect(evaluateRule(rel, 8, 4)).toMatchObject({ breached: true, changePct: 100, baseline: 4 });
    expect(evaluateRule(rel, 6, 4).breached).toBe(false); // exactly +50 % is not "more than"
    expect(evaluateRule(rel, 6.1, 4).breached).toBe(true);
    expect(evaluateRule(rel, 2, 1).breached).toBe(false); // below minCurrent: noise
    expect(evaluateRule(rel, 8, 4, { percent: 150 }).breached).toBe(false);
  });
  it("relative: zero baseline has no percentage", () => {
    expect(evaluateRule(rel, 9, 0)).toMatchObject({ breached: false, changePct: null });
    expect(evaluateRule({ ...rel, zeroBaselineValue: 5 }, 9, 0).breached).toBe(true);
    expect(evaluateRule({ ...rel, zeroBaselineValue: 5 }, 4, 0).breached).toBe(false);
    expect(evaluateRule(rel, 9, null).breached).toBe(false);
  });
});

describe("map classification (R-MP-2)", () => {
  const unit = null;
  it("quantiles produce ascending breaks and classes covering every value", () => {
    const values = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 100];
    const lg = buildLegend(values, { method: "quantile", classes: 4 }, unit);
    expect(lg.breaks).toEqual([...lg.breaks].sort((a, b) => a - b));
    expect(lg.classes).toBe(lg.breaks.length + 1);
    expect(classOf(100, lg.breaks)).toBe(lg.classes - 1);
    expect(classOf(1, lg.breaks)).toBe(0);
    expect(classOf(null, lg.breaks)).toBeNull();
  });
  it("manual breaks are kept and equal intervals split the range", () => {
    expect(buildLegend([1, 50], { method: "manual", classes: 3, breaks: [10, 20] }, unit).breaks).toEqual([10, 20]);
    expect(buildLegend([0, 90], { method: "equal", classes: 3 }, unit).breaks).toEqual([30, 60]);
  });
  it("degenerate data gives a single class", () => {
    expect(buildLegend([], { method: "quantile", classes: 6 }, unit)).toMatchObject({ breaks: [], classes: 1, min: null });
    expect(buildLegend([5, 5, 5], { method: "quantile", classes: 6 }, unit).classes).toBe(1);
  });
  it("manual classification needs classes - 1 ascending breaks", () => {
    expect(classificationSchema.safeParse({ method: "manual", classes: 3, breaks: [1] }).success).toBe(false);
    expect(classificationSchema.safeParse({ method: "manual", classes: 3, breaks: [5, 2] }).success).toBe(false);
  });
  it("rounds percentages to 100 with the largest remainder method", () => {
    expect(largestRemainder([1, 1, 1], 3)).toEqual([34, 33, 33]);
    expect(largestRemainder([58, 42], 100)).toEqual([58, 42]);
    expect(largestRemainder([5, 3, 2], 10).reduce((a, b) => a + b, 0)).toBe(100);
    expect(largestRemainder([0, 0], 0)).toEqual([0, 0]);
  });
});

describe("field filters", () => {
  it("binds every user supplied value as a parameter (no SQL injection)", () => {
    const evil = "x'); DROP TABLE indicators; --";
    const node = filterNodeSchema.parse({ op: "and", conditions: [{ op: "eq", field: "sex", value: evil }, { op: "in", field: "group/answer", values: [evil, "b"] }, { op: "contains", field: "tags", value: evil }] });
    const q = dialect.sqlToQuery(compileFilter(node));
    expect(q.sql).not.toContain("DROP TABLE");
    expect(q.params).toContain(evil);
  });
  it("rejects malformed field names, deep or oversized trees", () => {
    expect(filterNodeSchema.safeParse({ op: "eq", field: "a;b", value: 1 }).success).toBe(false);
    expect(filterNodeSchema.safeParse({ op: "eq", field: "a b", value: 1 }).success).toBe(false);
    let deep: unknown = { op: "exists", field: "a" };
    for (let i = 0; i < 7; i++) deep = { op: "not", condition: deep };
    expect(filterNodeSchema.safeParse(deep).success).toBe(false);
    expect(filterNodeSchema.safeParse({ op: "and", conditions: Array.from({ length: 60 }, () => ({ op: "exists", field: "a" })) }).success).toBe(false);
    expect(filterNodeSchema.safeParse({ op: "eq", field: "group/field", value: "x" }).success).toBe(true);
    expect(filterNodeSchema.safeParse({ op: "eq", field: "a.b.c", value: true }).success).toBe(true);
  });
  it("converts the dashboard filter format", () => {
    expect(parseFieldsParam(JSON.stringify([{ field: "sex", op: "neq", values: ["m", "x"] }]))).toEqual({ op: "nin", field: "sex", values: ["m", "x"] });
    expect(parseFieldsParam(JSON.stringify([]))).toBeNull();
    expect(parseFieldsParam(undefined)).toBeNull();
  });
});

describe("contract schemas", () => {
  it("indicator definitions are validated configuration", () => {
    expect(indicatorDefinitionSchema.safeParse({ kind: "ratio", numerator: { kind: "count" }, denominator: { kind: "sum", field: "n" }, scale: 100 }).success).toBe(true);
    expect(indicatorDefinitionSchema.safeParse({ kind: "ratio", numerator: { kind: "count" } }).success).toBe(false);
    expect(indicatorDefinitionSchema.safeParse({ kind: "median", field: "n" }).success).toBe(false);
    expect(indicatorDefinitionSchema.safeParse({ kind: "count", sql: "1; DROP" }).success).toBe(false);
  });
  it("PATCH schemas never inject defaults over stored values", () => {
    expect(updateThresholdSchema.parse({ name: "x" })).toEqual({ name: "x" });
    expect(updateIndicatorSchema.parse({ status: "archived" })).toEqual({ status: "archived" });
    expect(() => updateThresholdSchema.parse({})).toThrow();
    const created = createThresholdSchema.parse({ projectId: "6f1a2b3c-4d5e-4f60-8a7b-9c0d1e2f3a4b", name: "t", indicatorId: "6f1a2b3c-4d5e-4f60-8a7b-9c0d1e2f3a4c", rule: { type: "absolute", value: 1 }, targetLevel: "district" });
    expect(created).toMatchObject({ severity: "warning", minRepeatMinutes: 1440, enabled: true, recipients: [], targetIds: null });
    expect(created.rule).toMatchObject({ operator: "gt", windowDays: 1 });
    expect(createThresholdSchema.safeParse({ ...created, recipients: [{ channel: "sms", address: "x" }] }).success).toBe(false);
    // Gateway recipients (ADR-0021) next to the historical e-mail entries, which stay unchanged.
    const mixed = createThresholdSchema.parse({
      ...created,
      recipients: [{ channel: "email", address: "ops@example.test" }, { kind: "user", userId: "6f1a2b3c-4d5e-4f60-8a7b-9c0d1e2f3a4d" }, { kind: "role", role: "project_manager" }],
    });
    expect(mixed.recipients).toEqual([{ channel: "email", address: "ops@example.test" }, { kind: "user", userId: "6f1a2b3c-4d5e-4f60-8a7b-9c0d1e2f3a4d" }, { kind: "role", role: "project_manager" }]);
    expect(createThresholdSchema.safeParse({ ...created, recipients: [{ kind: "role", role: "administrator" }] }).success).toBe(false);
  });
});

describe("exports and notifications", () => {
  it("neutralises spreadsheet formulas and quotes CSV cells", () => {
    expect(safeCell("=cmd|' /C calc'!A0")).toBe("'=cmd|' /C calc'!A0");
    expect(safeCell("+1")).toBe("'+1");
    expect(safeCell(12)).toBe(12);
    expect(safeCell(null)).toBe("");
    const csv = toCsv({ title: "t", columns: [{ key: "a", label: "a" }], rows: [{ a: 'he said "hi"' }, { a: "=1+1" }], info: [["Data as of", "2026-03-20T10:00:00Z"]] });
    expect(csv.startsWith("﻿")).toBe(true);
    expect(csv).toContain('"he said ""hi"""');
    expect(csv).toContain("\"'=1+1\"");
  });
  it("renders a bilingual e-mail with aggregates only", () => {
    const m = renderAlertEmail({
      kind: "repeated",
      payload: {
        thresholdName: "Hausse",
        indicatorName: { fr: "Cas suspects", en: "Suspected cases" },
        unit: null,
        targetName: "Mahajanga I",
        targetLevel: "district",
        ruleType: "relative",
        value: 8,
        baseline: 4,
        changePct: 100,
        windowStart: "2026-03-18",
        windowEnd: "2026-03-20",
        severity: "critical",
        link: "https://mdp.example.test/?alert=a",
      },
    });
    expect(m.subject).toContain("Rappel / Reminder");
    expect(m.subject).toContain("CRITIQUE / CRITICAL");
    expect(m.text).toContain("Suspected cases");
    expect(m.text).toContain("+100 %");
    expect(m.text).toContain("https://mdp.example.test/?alert=a");
    expect(m.text).not.toContain("Acknowledge");
    const esc = renderAlertEmail({ kind: "escalated", ackLink: "https://mdp.example.test/a/tok", payload: { thresholdName: "Hausse", indicatorName: { fr: "Cas" }, unit: null, targetName: null, targetLevel: "country", ruleType: "absolute", value: 3, baseline: null, changePct: null, windowStart: "2026-03-18", windowEnd: "2026-03-20", severity: "critical", link: "/?alert=a", escalatedAfterMinutes: 30 } });
    expect(esc.subject).toContain("Escalade / Escalation");
    expect(esc.text).toContain("30 min");
    expect(esc.text).toContain("Acknowledge: https://mdp.example.test/a/tok");
  });
  it("labels a figure with the least advanced state it contains", () => {
    expect(leastAdvancedState(["validated", "provisional"])).toBe("provisional");
    expect(leastAdvancedState(["published", "validated"])).toBe("validated");
    expect(leastAdvancedState(["published"])).toBe("published");
  });
});

describe("field-filtered fact queries (single flight)", () => {
  const indicator = {
    id: "00000000-0000-0000-0000-0000000000a1",
    project_id: "00000000-0000-0000-0000-0000000000b1",
    form_key: null,
    kind: "count",
    definition: { kind: "count" },
    version: 1,
    computed_at: null,
  } as unknown as IndicatorRecord;
  const query: FactQuery = { src: FEED_SOURCE, indicator, grain: "day", level: "country", fields: { op: "eq", field: "sex", value: "f" } };

  function fakeDb(fail = false) {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const state = { calls: 0, release: () => release() };
    const db = {
      execute: async () => {
        state.calls++;
        await gate;
        if (fail) throw new Error("boom");
        return { rows: [{ state: "ingested", value: 2, denominator: null, n: 1, nb: 1 }] };
      },
    } as unknown as Executor;
    return { db, state };
  }

  it("runs one computation for identical concurrent queries, then serves the cache", async () => {
    clearFactCache();
    const { db, state } = fakeDb();
    const a = queryFacts(db, query);
    const b = queryFacts(db, { ...query });
    expect(inflightFactQueries()).toBe(1);
    state.release();
    const [ra, rb] = await Promise.all([a, b]);
    expect(state.calls).toBe(1);
    expect(rb).toBe(ra);
    expect(ra.nRecords).toBe(1);
    expect(inflightFactQueries()).toBe(0);
    await queryFacts(db, query);
    expect(state.calls).toBe(1);
  });

  it("does not keep a failed computation", async () => {
    clearFactCache();
    const failing = fakeDb(true);
    const a = queryFacts(failing.db, query);
    const b = queryFacts(failing.db, query);
    failing.state.release();
    await expect(a).rejects.toThrow("boom");
    await expect(b).rejects.toThrow("boom");
    expect(failing.state.calls).toBe(1);
    expect(inflightFactQueries()).toBe(0);
    const ok = fakeDb();
    const c = queryFacts(ok.db, query);
    ok.state.release();
    expect((await c).nRecords).toBe(1);
    expect(ok.state.calls).toBe(1);
  });
});

describe("server-side small cells of report values (R-NF-15)", () => {
  const v = (geographyCode: string, value: number, base: number, extra: { level?: "district" | "region"; geographyKind?: "site" | "category" } = {}) => ({
    indicatorCode: "ind", geographyCode, geographyName: geographyCode, periodStart: "2026-03-01", periodEnd: "2026-03-31", value, base, dataState: "validated" as const, ...extra,
  });
  it("never hides the national total, hides small units with one secondary cell per level, and keeps sites apart", () => {
    const out = suppressValues(
      [
        v("*", 100, 100),
        v("D1", 3, 3, { level: "district" }),
        v("D2", 60, 60, { level: "district" }),
        v("D3", 37, 37, { level: "district" }),
        v("R1", 100, 100, { level: "region" }),
        v("S1", 4, 4, { geographyKind: "site" }),
        v("S2", 2, 2, { geographyKind: "site" }),
      ],
      5,
    );
    const byCode = Object.fromEntries(out.map((x) => [x.geographyCode, x]));
    expect(byCode["*"]).toMatchObject({ value: 100 });
    expect(byCode.D1).toMatchObject({ value: null, suppressed: true });
    expect(byCode.D3).toMatchObject({ value: null, suppressed: true });
    expect(byCode.D2).toMatchObject({ value: 60 });
    expect(byCode.R1).toMatchObject({ value: 100 });
    expect([byCode.S1!.value, byCode.S2!.value]).toEqual([null, null]);
    expect(out.some((x) => "level" in x)).toBe(false);
  });
  it("hides every category of a breakdown whose base is below the threshold, as the screens do", () => {
    const small = suppressValues([v("*", 4, 4), v("bus", 3, 3, { geographyKind: "category" }), v("air", 1, 1, { geographyKind: "category" })], 5);
    expect(small.filter((x) => x.geographyKind === "category").every((x) => x.suppressed && x.value === null)).toBe(true);
    const large = suppressValues([v("*", 40, 40), v("bus", 38, 38, { geographyKind: "category" }), v("air", 2, 2, { geographyKind: "category" })], 5);
    expect(large.map((x) => x.value)).toEqual([40, 38, 2]);
  });
});
