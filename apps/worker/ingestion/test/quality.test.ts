import { describe, expect, it } from "vitest";
import { normalisationConfigSchema, qualityRuleSchema } from "@mdp/shared";
import { deriveSchema } from "../src/derive";
import { assessQuality, completenessOf, delayHoursOf, duplicateSignature, evaluateRules, isAnswered, requiredFieldsOf } from "../src/quality";

const SURVEY = deriveSchema({
  survey: [
    { type: "text", name: "nom", required: true },
    { type: "begin_group", name: "lieu" },
    { type: "select_one regions", name: "region", required: "true" },
    { type: "end_group" },
    { type: "integer", name: "personnes", required: true, relevant: "${type} = 'groupe'" },
    { type: "begin_group", name: "sante", relevant: "${malade} = 'oui'" },
    { type: "text", name: "symptome", required: true },
    { type: "end_group" },
    { type: "begin_repeat", name: "menage" },
    { type: "integer", name: "age", required: true },
    { type: "end_repeat" },
    { type: "note", name: "info", required: true },
    { type: "select_one sexes", name: "sexe", required: true },
  ],
});

describe("required questions and completeness", () => {
  it("marks the questions under a relevant condition as conditional", () => {
    const byPath = new Map(SURVEY.fields.map((f) => [f.path, f]));
    expect(byPath.get("personnes")?.conditional).toBe(true);
    expect(byPath.get("sante/symptome")?.conditional).toBe(true);
    expect(byPath.get("lieu/region")?.conditional).toBe(false);
  });

  it("takes the XLSForm required questions outside repeats and conditions, never an excluded one", () => {
    const cfg = normalisationConfigSchema.parse({ excludeFields: ["nom"] });
    expect(requiredFieldsOf(cfg, SURVEY)).toEqual(["lieu/region", "sexe"]);
    expect(requiredFieldsOf(normalisationConfigSchema.parse({ requiredFields: ["a", "a", "nom"], excludeFields: ["nom"] }), SURVEY)).toEqual(["a"]);
    expect(requiredFieldsOf(normalisationConfigSchema.parse({ requiredFields: [] }), SURVEY)).toEqual([]);
    expect(requiredFieldsOf(normalisationConfigSchema.parse({}), null)).toEqual([]);
  });

  it("is the share of the required questions answered, null when nothing is required", () => {
    expect(isAnswered("  ")).toBe(false);
    expect(isAnswered([])).toBe(false);
    expect(isAnswered(0)).toBe(true);
    expect(completenessOf({ a: 1, b: "", c: "x" }, ["a", "b", "c"])).toEqual({ completeness: 0.6667, missing: ["b"] });
    expect(completenessOf({}, [])).toEqual({ completeness: null, missing: [] });
  });
});

describe("delay", () => {
  it("is the time from the observation to the submission, unknown without an observation time", () => {
    const submitted = new Date("2026-03-02T10:00:00Z");
    expect(delayHoursOf(submitted, { at: new Date("2026-03-01T09:30:00Z"), flags: [] })).toBe(24.5);
    expect(delayHoursOf(submitted, { at: submitted, flags: ["event_time_from_submission"] })).toBeNull();
    expect(delayHoursOf(submitted, { at: null, flags: [] })).toBeNull();
  });
});

describe("validation rules", () => {
  const rules = [
    qualityRuleSchema.parse({ field: "age", kind: "range", min: 0, max: 120 }),
    qualityRuleSchema.parse({ field: "code", kind: "regex", pattern: "[A-Z]{2}-\\d{3}" }),
    qualityRuleSchema.parse({ field: "tel", kind: "required" }),
    qualityRuleSchema.parse({ field: "n", kind: "outlier" }),
  ];

  it("flags out-of-range, malformed, missing and outlying answers as <kind>:<field>", () => {
    const stats = new Map([["n", { n: 100, mean: 10, sd: 2 }]]);
    expect(evaluateRules({ age: 130, code: "AB-1234", n: 17 }, rules, stats)).toEqual(["range:age", "regex:code", "required:tel", "outlier:n"]);
    expect(evaluateRules({ age: "40", code: "AB-123", tel: "x", n: 15 }, rules, stats)).toEqual([]);
    // A non-numeric answer fails a range; a missing answer fails only `required`.
    expect(evaluateRules({ age: "abc", tel: "x" }, rules, stats)).toEqual(["range:age"]);
  });

  it("gives no outlier judgement without enough history or without spread", () => {
    expect(evaluateRules({ n: 1000, tel: "x" }, rules, new Map([["n", { n: 29, mean: 10, sd: 2 }]]))).toEqual([]);
    expect(evaluateRules({ n: 1000, tel: "x" }, rules, new Map([["n", { n: 100, mean: 10, sd: 0 }]]))).toEqual([]);
    expect(evaluateRules({ n: 1000, tel: "x" }, rules)).toEqual([]);
  });

  it("refuses incomplete or invalid rules", () => {
    expect(qualityRuleSchema.safeParse({ field: "a", kind: "range" }).success).toBe(false);
    expect(qualityRuleSchema.safeParse({ field: "a", kind: "range", min: 5, max: 1 }).success).toBe(false);
    expect(qualityRuleSchema.safeParse({ field: "a", kind: "regex" }).success).toBe(false);
    expect(qualityRuleSchema.safeParse({ field: "a", kind: "regex", pattern: "(" }).success).toBe(false);
    expect(qualityRuleSchema.safeParse({ field: "a", kind: "outlier", zscore: 0 }).success).toBe(false);
  });
});

describe("duplicate signature", () => {
  const ctx = { eventDate: "2026-03-01", place: "unit-1" };
  it("depends on the project, the date, the place and the configured answers, ignoring case and spaces", () => {
    const a = duplicateSignature("p1", { nom: " Rabe ", n: 3 }, ["nom", "n"], ctx);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(duplicateSignature("p1", { nom: "rabe", n: 3 }, ["nom", "n"], ctx)).toBe(a);
    expect(duplicateSignature("p2", { nom: "rabe", n: 3 }, ["nom", "n"], ctx)).not.toBe(a);
    expect(duplicateSignature("p1", { nom: "rabe", n: 3 }, ["nom", "n"], { ...ctx, eventDate: "2026-03-02" })).not.toBe(a);
    expect(duplicateSignature("p1", { nom: "rabe", n: 4 }, ["nom", "n"], ctx)).not.toBe(a);
  });
  it("is not computed without configuration, project or a complete set of answers", () => {
    expect(duplicateSignature("p1", { nom: "rabe" }, [], ctx)).toBeNull();
    expect(duplicateSignature(null, { nom: "rabe" }, ["nom"], ctx)).toBeNull();
    expect(duplicateSignature("p1", { nom: "rabe" }, ["nom", "n"], ctx)).toBeNull();
  });
});

describe("assessQuality", () => {
  it("combines completeness, delay, rules and signature", () => {
    const cfg = normalisationConfigSchema.parse({ requiredFields: ["a", "b"], duplicateKey: ["a"], rules: [{ field: "a", kind: "range", max: 1 }] });
    const q = assessQuality({
      cfg,
      schema: null,
      payload: { a: 5 },
      projectId: "p1",
      submittedAt: new Date("2026-03-01T12:00:00Z"),
      time: { at: new Date("2026-03-01T10:00:00Z"), date: "2026-03-01", flags: [] },
      place: "u",
    });
    expect(q).toMatchObject({ completeness: 0.5, delayHours: 2, flags: ["incomplete", "range:a"] });
    expect(q.signature).toMatch(/^[0-9a-f]{64}$/);
  });
});
