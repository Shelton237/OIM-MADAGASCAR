import { z } from "zod";

/**
 * Layout of the narrative report shown on the Reports screen (mock-up SECS / renderPreview) and used to fill the
 * Word export. It is project configuration (`projects.settings.reports.layout`), not code: sections, their state, the
 * paragraphs with named tokens, and how each token is computed from the indicators of the project.
 *
 * A paragraph is a text with `{name}` tokens. Every token is declared in the `values` of its section and resolved to
 * text parts flagged `computed` (highlighted on screen), so a figure never comes from the code of the routes.
 */

const code = z.string().min(1).max(100);
const decimals = z.number().int().min(0).max(4).default(0);
const metric = z.object({ indicator: code, site: code.optional() }).strict();

export const tokenSchema = z.discriminatedUnion("kind", [
  /** Report period. `pattern` may use {from} (day and month) and {to} (day, month and year). */
  z.object({ kind: z.literal("period"), pattern: z.string().max(200).default("{from} - {to}") }).strict(),
  /** One aggregate value (whole scope, or one site). */
  z
    .object({ kind: z.literal("scalar"), indicator: code, site: code.optional(), format: z.enum(["int", "words", "decimal"]).default("int"), decimals, suffix: z.string().max(100).default("") })
    .strict(),
  /** numerator / sum(parts), as a percentage. */
  z.object({ kind: z.literal("ratio"), numerator: metric, parts: z.array(metric).min(1).max(10), unit: z.enum(["pour cent", "percent"]).default("pour cent"), decimals }).strict(),
  /** Value of an indicator for an administrative unit (by code) as a percentage of the whole scope. */
  z.object({ kind: z.literal("unitShare"), indicator: code, unit: code, decimals }).strict(),
  /** "Boeny (96 %), Melaky (3 %)": the main categories of a breakdown, shares of the listed ones (or of the base). */
  z
    .object({ kind: z.literal("categories"), indicator: code, site: code.optional(), limit: z.number().int().min(1).max(20).default(5), shareOf: z.enum(["listed", "base"]).default("listed"), decimals })
    .strict(),
  /** Share of one category of a breakdown over its base (e.g. "yes" of a yes/no question). */
  z.object({ kind: z.literal("categoryShare"), indicator: code, category: code, site: code.optional(), decimals }).strict(),
  /** Site with the highest or lowest share of a category: its percentage or its name. */
  z.object({ kind: z.literal("siteRank"), indicator: code, category: code, which: z.enum(["max", "min"]), output: z.enum(["value", "name"]), decimals }).strict(),
  /** "Aéroport (72 %), Port Be (70 %)": share of a category at each site of the layout, largest first. */
  z.object({ kind: z.literal("siteShares"), indicator: code, category: code, decimals }).strict(),
  /** "6 enquêteurs et 1 superviseur" from the site pages of the project. */
  z.object({ kind: z.literal("staff") }).strict(),
  /** Text kept in the site pages configuration (not computed). */
  z.object({ kind: z.literal("siteText"), site: code, field: z.enum(["description"]).default("description") }).strict(),
]);
export type Token = z.infer<typeof tokenSchema>;

const barsSource = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("categories"), indicator: code, site: code.optional(), limit: z.number().int().min(1).max(20).default(6), decimals }).strict(),
  z.object({ kind: z.literal("siteShares"), indicator: code, category: code, decimals }).strict(),
]);

export const blockSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("heading"), text: z.string().max(500) }).strict(),
  z.object({ type: z.literal("paragraph"), text: z.string().max(4000), tone: z.enum(["normal", "muted"]).default("normal") }).strict(),
  z.object({ type: z.literal("line"), caption: z.string().max(300), indicators: z.array(code).min(1).max(6), site: code.optional() }).strict(),
  z.object({ type: z.literal("bars"), caption: z.string().max(300), source: barsSource }).strict(),
  z.object({ type: z.literal("manual") }).strict(),
]);
export type Block = z.infer<typeof blockSchema>;

export const SECTION_STATES = ["generated", "template", "manual"] as const;
export type SectionState = (typeof SECTION_STATES)[number];

export const sectionSchema = z
  .object({
    key: z.string().regex(/^[a-z0-9_]{1,60}$/),
    title: z.string().min(1).max(200),
    state: z.enum(SECTION_STATES),
    /** Default site (code) of the tokens of the section. */
    site: code.optional(),
    /** The platform may prepare an AI first draft of this section (when AI is enabled for the project). */
    ai: z.boolean().default(false),
    /** What the AI first draft of this section should cover (sent as the section instruction); default: a generic one. */
    aiInstruction: z.string().trim().min(1).max(500).optional(),
    values: z.record(z.string().regex(/^[a-z0-9_]{1,60}$/), tokenSchema).default({}),
    blocks: z.array(blockSchema).max(40),
  })
  .strict();
export type SectionDef = z.infer<typeof sectionSchema>;

export const layoutSchema = z
  .object({
    runningTitle: z.string().min(1).max(300),
    /** Sites named in the report: label of the figures and the way the text designates them. */
    sites: z.array(z.object({ code, short: z.string().max(100), locative: z.string().max(150) }).strict()).max(50).default([]),
    sections: z.array(sectionSchema).min(1).max(60),
  })
  .strict()
  .superRefine((l, ctx) => {
    const seen = new Set<string>();
    l.sections.forEach((s, i) => {
      if (seen.has(s.key)) ctx.addIssue({ code: "custom", path: ["sections", i, "key"], message: "Duplicate section key" });
      seen.add(s.key);
    });
  });
export type ReportLayout = z.infer<typeof layoutSchema>;

/** The layout stored in the project settings, or null when the project has none (or an invalid one). */
export function readLayout(settings: unknown): ReportLayout | null {
  const raw = (settings as { reports?: { layout?: unknown } } | null)?.reports?.layout;
  if (!raw) return null;
  const parsed = layoutSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}
