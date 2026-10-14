import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { aiPayloadLogs, auditActor, datasets, datasetSubmissions, projects, recordAudit, reportAiDrafts, submissions, type Db, type ReportRow, type RequestContext } from "@mdp/db";
import { DEFAULT_EXPORTABLE_STATES, reportParametersSchema, type ReportParameters } from "@mdp/shared";
import { fail } from "../errors";
import { getProviders, type ValuesResult } from "../providers";
import { categorySpec, lineSpec, literalPercentFormat, type ChartRegistry, type ChartStyle } from "./charts";
import { formatNumber, TOTAL_GEOGRAPHY } from "./data";
import { INTL_LOCALE, reportMessages, type ReportLocale } from "./i18n";
import { readLayout, type Block, type ReportLayout, type SectionDef, type Token } from "./layout";

/**
 * Structured preview of the narrative report (Reports screen, mock-up renderPreview). The result is data, never HTML:
 * headings, paragraphs made of plain and computed parts, figures with their series, and the section to be written by
 * a person. Every figure is read from the registered providers (the same aggregates as the dashboards) with the states
 * of the report parameters; nothing individual is read and nothing is invented (R-RP-3, R-RP-7).
 */

export interface Part {
  text: string;
  bold?: true;
  computed?: true;
  source?: string;
}

export type PreviewBlock =
  | { type: "heading"; text: string }
  | { type: "text"; parts: Part[]; tone?: "muted" }
  | { type: "figure"; kind: "line"; caption: string; alt: string; summary: string; series: { key: string; label: string; points: { x: string; y: number | null }[] }[] }
  | { type: "figure"; kind: "bars"; caption: string; alt: string; summary: string; bars: { key: string; label: string; value: number; display: string }[] }
  | { type: "manual"; body: string; savedAt: string | null };

export interface SectionPreview {
  key: string;
  title: string;
  kind: SectionDef["state"];
  index: number;
  total: number;
  footer: string;
  runningTitle: string;
  provisional: boolean;
  /**
   * Basis of the figures: the states included and, in `submissions`, the number of submissions in batches of those states
   * whose date falls in the period (null when it cannot be counted).
   */
  dataState: { states: string[]; provisional: boolean; dataAsOf: string | null; submissions: number | null };
  blocks: PreviewBlock[];
  /** `checks.unverifiedNumbers`: numbers of the text absent from the payload sent (to be checked before accepting). */
  aiDraft: { text: string; model: string; generatedAt: string; status: "pending" | "accepted" | "edited" | "rejected"; checks: { unverifiedNumbers: string[] } } | null;
}

const NBSP = "\u00a0";

/** Numbers, dates and words follow the language of the report (`parameters.locale`). */
function fixed(value: number, decimals: number, locale: ReportLocale): string {
  return new Intl.NumberFormat(INTL_LOCALE[locale], { minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(value);
}
const round = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;
const day = (iso: string, withYear: boolean, locale: ReportLocale) =>
  new Intl.DateTimeFormat(INTL_LOCALE[locale], { day: "numeric", month: "long", ...(withYear ? { year: "numeric" } : {}), timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));
/** Percentage sign: "38 %" in French (no-break space), "38%" in English. */
const pctSign = (locale: ReportLocale) => (locale === "fr" ? `${NBSP}%` : "%");

// ------------------------------------------------------------------------------------------------ manual texts

const manualKey = (reportId: string) => `report_sections:${reportId}`;
type ManualStore = Record<string, { body: string; savedAt: string }>;

async function readManual(db: Db, report: ReportRow): Promise<ManualStore> {
  const res = await db.execute(sql`SELECT value FROM settings WHERE country_id = ${report.countryId}::uuid AND key = ${manualKey(report.id)}`);
  return ((res.rows[0] as { value?: ManualStore } | undefined)?.value ?? {}) as ManualStore;
}

export const MAX_MANUAL_CHARS = 50_000;

/** Saves the text a person wrote for a section "to be written" (never overwritten by a generation). */
export async function saveManualSection(db: Db, ctx: RequestContext, report: ReportRow, sectionKey: string, body: string): Promise<{ savedAt: string }> {
  const section = await loadSection(db, report, sectionKey);
  if (section.def.state !== "manual") throw fail("section_not_manual", "conflict", "Only sections to be written by a person accept text");
  if (body.length > MAX_MANUAL_CHARS) throw fail("text_too_long", "validation_failed", `The text is limited to ${MAX_MANUAL_CHARS} characters`);
  const savedAt = new Date().toISOString();
  await db.transaction(async (tx) => {
    const current = await readManual(tx as unknown as Db, report);
    const next: ManualStore = { ...current, [sectionKey]: { body, savedAt } };
    await tx.execute(
      sql`INSERT INTO settings (country_id, key, value) VALUES (${report.countryId}::uuid, ${manualKey(report.id)}, ${JSON.stringify(next)}::jsonb)
          ON CONFLICT (country_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    );
    await recordAudit(tx, {
      actor: auditActor(ctx.actor),
      countryId: report.countryId,
      projectId: report.projectId,
      action: "report.section.save",
      entityType: "report",
      entityId: report.id,
      next: { section: sectionKey, characters: body.length },
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
  });
  return { savedAt };
}

// ------------------------------------------------------------------------------------------------ context

interface Loaded {
  layout: ReportLayout;
  def: SectionDef;
  index: number;
}

async function projectSettings(db: Db, projectId: string): Promise<unknown> {
  const [p] = await db.select({ settings: projects.settings }).from(projects).where(eq(projects.id, projectId));
  return p?.settings ?? null;
}

/** The layout of the report's project, or an error when it has none. */
export async function layoutOf(db: Db, report: ReportRow): Promise<ReportLayout | null> {
  return readLayoutOfProject(db, report.projectId);
}

export async function readLayoutOfProject(db: Db, projectId: string): Promise<ReportLayout | null> {
  return readLayout(await projectSettings(db, projectId));
}

async function loadSection(db: Db, report: ReportRow, key: string | undefined): Promise<Loaded> {
  const layout = await layoutOf(db, report);
  if (!layout) throw fail("no_layout", "not_found", "This project has no report layout");
  const index = key ? layout.sections.findIndex((s) => s.key === key) : 0;
  if (index < 0) throw fail("unknown_section", "validation_failed", "Unknown section", { section: key });
  return { layout, def: layout.sections[index] as SectionDef, index };
}

/** Sections of the screen list: key, title, state; AI review state from the drafts of the report. */
export async function listLayoutSections(db: Db, report: ReportRow) {
  const layout = await layoutOf(db, report);
  if (!layout) return null;
  const manual = await readManual(db, report);
  const drafts = await db.select().from(reportAiDrafts).where(eq(reportAiDrafts.reportId, report.id)).orderBy(desc(reportAiDrafts.createdAt));
  return layout.sections.map((s) => ({
    key: s.key,
    title: s.title,
    kind: s.state,
    hasData: s.state === "manual" ? Boolean(manual[s.key]?.body) : true,
    aiDraftStatus: (drafts.find((d) => d.sectionKey === s.key)?.status ?? null) as "pending" | "accepted" | "edited" | "rejected" | null,
  }));
}

class Computer {
  private readonly values = new Map<string, Promise<ValuesResult>>();
  dataAsOf: string | null = null;
  constructor(
    readonly db: Db,
    readonly report: ReportRow,
    readonly parameters: ReportParameters,
    readonly layout: ReportLayout,
    readonly settings: unknown,
  ) {}

  get locale(): ReportLocale {
    return this.parameters.locale === "en" ? "en" : "fr";
  }

  private fetch(indicator: string, geography?: string): Promise<ValuesResult> {
    const key = geography ? `${indicator}|${geography}` : indicator;
    let p = this.values.get(key);
    if (!p) {
      p = getProviders().indicators.getValues({
        projectId: this.report.projectId,
        period: this.parameters.period,
        indicatorCodes: [indicator],
        ...(geography ? { geographyCodes: [geography] } : {}),
        states: this.parameters.states,
      });
      this.values.set(key, p);
    }
    return p;
  }

  private submissionCount: Promise<number | null> | null = null;

  /**
   * Number of submissions the report is based on: submissions linked to a batch (dataset) of the project whose state is
   * one of the report states, dated (event date, else submission date in the reference zone, like the dashboards) within the period. A count only (R-RP-7);
   * computed once per preview or export.
   */
  submissions(): Promise<number | null> {
    if (!this.submissionCount) this.submissionCount = this.countSubmissions().catch(() => null);
    return this.submissionCount;
  }

  private countSubmissions(): Promise<number> {
    return countBasisSubmissions(this.db, this.report, this.parameters);
  }

  private seen(asOf: string) {
    if (!this.dataAsOf || asOf > this.dataAsOf) this.dataAsOf = asOf;
  }

  /** Value for the whole scope ("*"), a site or a unit code: the default answer first, then the code asked for by name (regions, communes). */
  async metric(indicator: string, geography: string): Promise<number | null> {
    const allowed = new Set<string>(this.parameters.states);
    const find = (r: ValuesResult) => r.values.find((v) => v.indicatorCode === indicator && v.geographyCode === geography && allowed.has(v.dataState));
    const first = await this.fetch(indicator);
    this.seen(first.dataAsOf);
    const hit = find(first);
    if (hit || geography === TOTAL_GEOGRAPHY) return hit?.value ?? null;
    const named = await this.fetch(indicator, geography);
    this.seen(named.dataAsOf);
    return find(named)?.value ?? null;
  }

  async breakdown(indicator: string, site?: string) {
    const r = await getProviders().report.getBreakdown({ projectId: this.report.projectId, period: this.parameters.period, indicatorCode: indicator, siteCode: site, states: this.parameters.states });
    this.seen(r.dataAsOf);
    return r;
  }

  siteConfig(code: string): { description?: string; enumerators: number; supervisors: number } | null {
    const sites = (this.settings as { analytics?: { sitePages?: { sites?: Record<string, { description?: unknown; enumerators?: number; supervisors?: number }> } } } | null)?.analytics?.sitePages?.sites;
    const s = sites?.[code];
    if (!s) return null;
    const d = s.description;
    const description = typeof d === "string" ? d : d && typeof d === "object" ? ((d as Record<string, string>).fr ?? Object.values(d as Record<string, string>)[0]) : undefined;
    return { description, enumerators: s.enumerators ?? 0, supervisors: s.supervisors ?? 0 };
  }
}

const dash = (text = "-"): Part[] => [{ text, computed: true }];

async function resolveToken(c: Computer, section: SectionDef, token: Token): Promise<Part[]> {
  const site = (s?: string) => s ?? section.site;
  const geo = (s?: string) => site(s) ?? TOTAL_GEOGRAPHY;
  const src = (indicator: string, s?: string) => (site(s) ? `${indicator} @ ${site(s)}` : indicator);

  switch (token.kind) {
    case "period": {
      const { start, end } = c.parameters.period;
      return [{ text: token.pattern.replace("{from}", day(start, false, c.locale)).replace("{to}", day(end, true, c.locale)), computed: true, source: `period ${start} / ${end}` }];
    }
    case "scalar": {
      const v = await c.metric(token.indicator, geo(token.site));
      if (v === null) return dash();
      const words = reportMessages(c.locale).numberWords;
      const body = token.format === "words" && Number.isInteger(v) && v >= 0 && v < words.length ? (words[v] as string) : token.format === "decimal" ? fixed(v, token.decimals, c.locale) : formatNumber(v, c.locale);
      return [{ text: `${body}${token.suffix}`, computed: true, source: src(token.indicator, token.site) }];
    }
    case "ratio": {
      const num = await c.metric(token.numerator.indicator, geo(token.numerator.site));
      const all = await Promise.all(token.parts.map((p) => c.metric(p.indicator, geo(p.site))));
      const total = all.reduce<number>((a, v) => a + (v ?? 0), 0);
      if (num === null || !(total > 0)) return dash();
      const pct = fixed(round((num / total) * 100, token.decimals), token.decimals, c.locale);
      return [{ text: token.unit === "percent" ? `${pct}${pctSign(c.locale)}` : `${pct} ${reportMessages(c.locale).perCent}`, computed: true, source: `${token.numerator.indicator} / ${token.parts.map((p) => p.indicator).join(" + ")}` }];
    }
    case "unitShare": {
      const [v, total] = await Promise.all([c.metric(token.indicator, token.unit), c.metric(token.indicator, TOTAL_GEOGRAPHY)]);
      if (v === null || !(total && total > 0)) return dash();
      return [{ text: `${fixed(round((v / total) * 100, token.decimals), token.decimals, c.locale)} ${reportMessages(c.locale).perCent}`, computed: true, source: `${token.indicator} @ ${token.unit}` }];
    }
    case "categories": {
      const b = await c.breakdown(token.indicator, site(token.site));
      const top = [...b.categories].sort((x, y) => y.value - x.value || (x.code < y.code ? -1 : 1)).slice(0, token.limit);
      const denominator = token.shareOf === "base" ? (b.base ?? 0) : top.reduce((a, x) => a + x.value, 0);
      if (!top.length || !(denominator > 0)) return dash();
      const parts: Part[] = [];
      top.forEach((cat, i) => {
        parts.push({ text: `${i ? ", " : ""}${cat.label} (` });
        parts.push({ text: `${fixed(round((cat.value / denominator) * 100, token.decimals), token.decimals, c.locale)}${pctSign(c.locale)}`, computed: true, source: src(token.indicator, token.site) });
        parts.push({ text: ")" });
      });
      return parts;
    }
    case "categoryShare": {
      const b = await c.breakdown(token.indicator, site(token.site));
      const cat = b.categories.find((x) => x.code === token.category);
      if (!cat || !(b.base && b.base > 0)) return dash();
      return [{ text: `${fixed(round((cat.value / b.base) * 100, token.decimals), token.decimals, c.locale)}${pctSign(c.locale)}`, computed: true, source: `${src(token.indicator, token.site)} / ${token.category}` }];
    }
    case "siteRank": {
      const ranked: { code: string; share: number }[] = [];
      for (const s of c.layout.sites) {
        const b = await c.breakdown(token.indicator, s.code);
        const cat = b.categories.find((x) => x.code === token.category);
        if (cat && b.base && b.base > 0) ranked.push({ code: s.code, share: (cat.value / b.base) * 100 });
      }
      ranked.sort((a, b) => (token.which === "max" ? b.share - a.share : a.share - b.share) || (a.code < b.code ? -1 : 1));
      const best = ranked[0];
      if (!best) return dash();
      if (token.output === "name") {
        const label = c.layout.sites.find((s) => s.code === best.code)?.locative ?? best.code;
        return [{ text: label, computed: true, source: `${token.indicator} / ${token.category}` }];
      }
      return [{ text: `${fixed(round(best.share, token.decimals), token.decimals, c.locale)}${pctSign(c.locale)}`, computed: true, source: `${token.indicator} / ${token.category}` }];
    }
    case "siteShares": {
      const list: { label: string; share: number }[] = [];
      for (const st of c.layout.sites) {
        const b = await c.breakdown(token.indicator, st.code);
        const cat = b.categories.find((x) => x.code === token.category);
        if (cat && b.base && b.base > 0) list.push({ label: st.short, share: (cat.value / b.base) * 100 });
      }
      list.sort((a, b) => b.share - a.share || (a.label < b.label ? -1 : 1));
      if (!list.length) return dash();
      const parts: Part[] = [];
      list.forEach((x, i) => {
        parts.push({ text: `${i ? ", " : ""}${x.label} (` });
        parts.push({ text: `${fixed(round(x.share, token.decimals), token.decimals, c.locale)}${pctSign(c.locale)}`, computed: true, source: `${token.indicator} / ${token.category} @ ${x.label}` });
        parts.push({ text: ")" });
      });
      return parts;
    }
    case "staff": {
      const codes = c.layout.sites.length ? c.layout.sites.map((s) => s.code) : Object.keys(((c.settings as { analytics?: { sitePages?: { sites?: object } } } | null)?.analytics?.sitePages?.sites ?? {}) as object);
      const cfg = codes.map((x) => c.siteConfig(x)).filter((x): x is NonNullable<typeof x> => x !== null);
      const e = cfg.reduce((a, x) => a + x.enumerators, 0);
      const s = cfg.reduce((a, x) => a + x.supervisors, 0);
      if (!cfg.length) return dash();
      return [{ text: reportMessages(c.locale).staff(e, s), computed: true, source: "sitePages" }];
    }
    case "siteText": {
      const text = c.siteConfig(token.site)?.description;
      return text ? [{ text }] : dash();
    }
  }
}

/** `**bold**` markers of the layout texts. */
function boldSplit(text: string): Part[] {
  const out: Part[] = [];
  text.split(/(\*\*[^*]+\*\*)/).forEach((piece) => {
    if (/^\*\*[^*]+\*\*$/.test(piece)) out.push({ text: piece.slice(2, -2), bold: true });
    else if (piece) out.push({ text: piece });
  });
  return out;
}

function merge(parts: Part[]): Part[] {
  const out: Part[] = [];
  for (const p of parts) {
    const last = out[out.length - 1];
    if (last && !last.computed && !p.computed && Boolean(last.bold) === Boolean(p.bold)) last.text += p.text;
    else if (p.text !== "") out.push({ ...p });
  }
  return out;
}

async function interpolate(c: Computer, section: SectionDef, text: string): Promise<Part[]> {
  const parts: Part[] = [];
  let last = 0;
  for (const m of text.matchAll(/\{([a-z0-9_]+)\}/g)) {
    parts.push(...boldSplit(text.slice(last, m.index)));
    const token = section.values[m[1] as string];
    if (token) parts.push(...(await resolveToken(c, section, token)));
    else parts.push({ text: m[0] });
    last = (m.index ?? 0) + m[0].length;
  }
  parts.push(...boldSplit(text.slice(last)));
  return merge(parts);
}

const plain = (parts: Part[]) => parts.map((p) => p.text).join("");

async function buildBlock(c: Computer, section: SectionDef, block: Block, manual: ManualStore): Promise<PreviewBlock[]> {
  switch (block.type) {
    case "heading":
      return [{ type: "heading", text: plain(await interpolate(c, section, block.text)) }];
    case "paragraph":
      return [{ type: "text", parts: await interpolate(c, section, block.text), ...(block.tone === "muted" ? { tone: "muted" as const } : {}) }];
    case "line": {
      const r = await getProviders().report.getSeries({ projectId: c.report.projectId, period: c.parameters.period, indicatorCodes: block.indicators, siteCode: block.site ?? section.site, states: c.parameters.states });
      const series = r.series.map((s) => ({ key: s.code, label: s.label, points: s.points }));
      const summary = series.map((s) => reportMessages(c.locale).labelValue(s.label, formatNumber(s.points.reduce((a, p) => a + (p.y ?? 0), 0), c.locale))).join(", ");
      return [{ type: "figure", kind: "line", caption: block.caption, alt: block.caption, summary: `${summary} (${c.parameters.period.start} - ${c.parameters.period.end})`, series }];
    }
    case "bars": {
      const src = block.source;
      let bars: { key: string; label: string; value: number; display: string }[] = [];
      if (src.kind === "categories") {
        const b = await c.breakdown(src.indicator, src.site ?? section.site);
        const base = b.base ?? 0;
        bars = [...b.categories]
          .sort((x, y) => y.value - x.value || (x.code < y.code ? -1 : 1))
          .slice(0, src.limit)
          .filter(() => base > 0)
          .map((x) => {
            const v = round((x.value / base) * 100, src.decimals);
            return { key: x.code, label: x.label, value: v, display: `${fixed(v, src.decimals, c.locale)}${pctSign(c.locale)}` };
          });
      } else {
        for (const s of c.layout.sites) {
          const b = await c.breakdown(src.indicator, s.code);
          const cat = b.categories.find((x) => x.code === src.category);
          if (cat && b.base && b.base > 0) {
            const v = round((cat.value / b.base) * 100, src.decimals);
            bars.push({ key: s.code, label: s.short, value: v, display: `${fixed(v, src.decimals, c.locale)}${pctSign(c.locale)}` });
          }
        }
        bars.sort((x, y) => y.value - x.value || (x.key < y.key ? -1 : 1));
      }
      return [{ type: "figure", kind: "bars", caption: block.caption, alt: block.caption, summary: bars.map((b) => reportMessages(c.locale).labelValue(b.label, b.display)).join(", "), bars }];
    }
    case "manual": {
      const saved = manual[section.key];
      return [{ type: "manual", body: saved?.body ?? "", savedAt: saved?.savedAt ?? null }];
    }
  }
}

/**
 * Newest non rejected AI draft of a section. With `period`, only a draft written from a payload of that very period
 * counts: a scheduled bulletin never carries the narrative of another period.
 */
async function draftOf(db: Db, report: ReportRow, key: string, period?: { start: string; end: string }): Promise<SectionPreview["aiDraft"]> {
  const [row] = await db
    .select({ d: reportAiDrafts, payload: aiPayloadLogs.payload })
    .from(reportAiDrafts)
    .leftJoin(aiPayloadLogs, eq(aiPayloadLogs.id, reportAiDrafts.payloadLogId))
    .where(and(eq(reportAiDrafts.reportId, report.id), eq(reportAiDrafts.sectionKey, key)))
    .orderBy(desc(reportAiDrafts.createdAt))
    .limit(1);
  const d = row?.d;
  if (!d || d.status === "rejected") return null;
  if (period && !samePeriod(row?.payload, period)) return null;
  return {
    text: d.text,
    model: d.model,
    generatedAt: d.createdAt.toISOString(),
    status: d.status as "pending" | "accepted" | "edited",
    checks: { unverifiedNumbers: d.checks?.unverifiedNumbers ?? [] },
  };
}

/** True when an AI payload (ai_payload_logs.payload) was built for this period. */
export function samePeriod(payload: unknown, period: { start: string; end: string }): boolean {
  const p = (payload as { period?: { start?: unknown; end?: unknown } } | null | undefined)?.period;
  return Boolean(p && p.start === period.start && p.end === period.end);
}

interface PreviewOptions {
  /** Only AI drafts written for the period of the parameters (automatic deliveries). */
  draftsOfPeriodOnly?: boolean;
}

async function previewWith(c: Computer, loaded: Loaded, manual: ManualStore, opts: PreviewOptions = {}): Promise<SectionPreview> {
  const { def, index, layout } = loaded;
  const blocks: PreviewBlock[] = [];
  for (const b of def.blocks) blocks.push(...(await buildBlock(c, def, b, manual)));
  const provisional = c.parameters.states.some((s) => !(DEFAULT_EXPORTABLE_STATES as readonly string[]).includes(s));
  return {
    key: def.key,
    title: def.title,
    kind: def.state,
    index: index + 1,
    total: layout.sections.length,
    footer: `${index + 1} / ${layout.sections.length}`,
    runningTitle: layout.runningTitle,
    provisional,
    dataState: { states: [...c.parameters.states].sort(), provisional, dataAsOf: c.dataAsOf, submissions: await c.submissions() },
    blocks,
    aiDraft: await draftOf(c.db, c.report, def.key, opts.draftsOfPeriodOnly ? c.parameters.period : undefined),
  };
}

async function computer(db: Db, report: ReportRow, layout: ReportLayout, parameters?: ReportParameters): Promise<Computer> {
  return new Computer(db, report, parameters ?? reportParametersSchema.parse(report.parameters), layout, await projectSettings(db, report.projectId));
}

/** Preview of one section (GET /reports/:id/preview). */
export async function previewSection(db: Db, report: ReportRow, sectionKey?: string): Promise<SectionPreview> {
  const loaded = await loadSection(db, report, sectionKey);
  const c = await computer(db, report, loaded.layout);
  return previewWith(c, loaded, await readManual(db, report));
}

/** Every section, for the Word export. */
export async function previewAll(db: Db, report: ReportRow, parameters: ReportParameters, opts: PreviewOptions = {}): Promise<SectionPreview[] | null> {
  const layout = await layoutOf(db, report);
  if (!layout) return null;
  const c = await computer(db, report, layout, parameters);
  const manual = await readManual(db, report);
  const out: SectionPreview[] = [];
  for (let index = 0; index < layout.sections.length; index++) out.push(await previewWith(c, { layout, def: layout.sections[index] as SectionDef, index }, manual, opts));
  return out;
}

/**
 * Number of submissions a report is based on: submissions linked to a batch (dataset) of the project whose state is
 * one of the report states, dated (event date, else submission date) within the period. A count only (R-RP-7).
 */
export async function countBasisSubmissions(db: Db, report: Pick<ReportRow, "countryId" | "projectId">, parameters: Pick<ReportParameters, "period" | "states">): Promise<number> {
  const { start, end } = parameters.period;
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(datasetSubmissions)
    .innerJoin(datasets, eq(datasets.id, datasetSubmissions.datasetId))
    .innerJoin(submissions, eq(submissions.id, datasetSubmissions.submissionId))
    .where(
      and(
        eq(datasets.countryId, report.countryId),
        eq(datasets.projectId, report.projectId),
        inArray(datasets.state, parameters.states),
        // Same day as the dashboards (stored column of migration 0079, served by the (project_id, observed_on) index).
        sql`${submissions.observedOn} BETWEEN ${start}::date AND ${end}::date`,
        // Usable rows only: a KoBo edit (superseded) or a deletion in KoBo must not be counted (migration 0070).
        sql`${submissions.supersededBy} IS NULL AND ${submissions.koboDeletedAt} IS NULL`,
      ),
    );
  return Number(row?.n ?? 0);
}

/** Native charts of the figures of the layout (`{figure_chart}` inside `{#figures}`). */
export interface DocChartOptions {
  registry: ChartRegistry;
  style: ChartStyle;
}

/**
 * Plain structure of the narrative for the template loop `{#report_sections}`, in the language of the report. Each
 * figure keeps its caption and one line per series (period total) or bar, and, with `charts`, a native chart
 * (`{figure_chart}`).
 */
export function docSections(previews: SectionPreview[], locale: ReportLocale = "fr", charts?: DocChartOptions) {
  const L = reportMessages(locale);
  return previews.map((p) => {
    const paragraphs: { para: string }[] = [];
    const figures: { figure_caption: string; figure_chart: string; figure_lines: { line_label: string; line_value: string }[] }[] = [];
    for (const b of p.blocks) {
      if (b.type === "heading") {
        if (b.text !== p.title) paragraphs.push({ para: b.text });
      } else if (b.type === "text") paragraphs.push({ para: plain(b.parts) });
      else if (b.type === "manual") paragraphs.push({ para: b.body.trim() ? b.body : L.manualPending });
      else if (b.type === "figure" && b.kind === "bars") {
        const decimals = b.bars.some((x) => !Number.isInteger(x.value)) ? 1 : 0;
        const spec = charts
          ? categorySpec("bar", b.bars.map((x) => ({ label: x.label, value: x.value })), {
              title: null,
              seriesName: b.caption,
              locale,
              style: charts.style,
              format: literalPercentFormat(locale, decimals),
              keepOrder: true,
            })
          : null;
        figures.push({
          figure_caption: b.caption,
          figure_chart: spec && charts ? charts.registry.add({ ...spec, alt: `${b.caption}. ${b.summary}`.slice(0, 1000) }) : "",
          figure_lines: b.bars.map((x) => ({ line_label: x.label, line_value: x.display })),
        });
      } else if (b.type === "figure") {
        const spec = charts ? lineSpec(b.series, { title: null, locale, style: charts.style }) : null;
        figures.push({
          figure_caption: b.caption,
          figure_chart: spec && charts ? charts.registry.add({ ...spec, alt: `${b.caption}. ${b.summary}`.slice(0, 1000) }) : "",
          figure_lines: b.series.map((s) => ({ line_label: s.label, line_value: formatNumber(s.points.reduce((a, q) => a + (q.y ?? 0), 0), locale) })),
        });
      }
    }
    if (p.aiDraft && p.aiDraft.status !== "pending") paragraphs.push({ para: `[${L.draftReviewed}] ${p.aiDraft.text}` });
    return { section_no: String(p.index), section_title: p.title, paragraphs, figures };
  });
}
