import { sql } from "drizzle-orm";
import { auditActor, recordAudit, requireProject, ServiceError, type Db, type Executor, type RequestContext, type SessionUser } from "@mdp/db";
import { createIndicatorSchema, type ApplyIndicatorPackInput, type IndicatorDefinition, type LocalizedText } from "@mdp/shared";
import type { MapSettings, SitePagesConfig } from "./contract";
import { createIndicator } from "./indicators";
import { DTM_PACK } from "./packs/dtm";
import type { IndicatorPack } from "./packs/types";
import { rows } from "./source";

export type { IndicatorPack, PackIndicator } from "./packs/types";

/**
 * Indicator packs: a ready-made set of indicators for a family of questionnaires, applied to a project in one go. A pack
 * is data (`packs/*.ts`, ADR-0004). It names questions, not record keys: KoBo keeps the groups of a questionnaire in the
 * keys of a record ("demographics/type_mouvement"), so each name is resolved against the questionnaire of the form
 * chosen in the project. Applying a pack only adds: an indicator whose code exists is left as it is, and the settings of
 * the monitoring point pages and of the map already stored in the project are kept.
 */

export const INDICATOR_PACKS: readonly IndicatorPack[] = [DTM_PACK];

/** Answer lists longer than this keep their labels but not their order: unanswered choices are then not listed. */
const ORDERED_CHOICES_MAX = 30;
const SITE_ROLES = ["entries", "exits", "observed", "origin", "destination", "transport", "sex"] as const;

// ------------------------------------------------------------------ resolution (pure)

const FIELD_KEYS = new Set(["field", "weight"]);

/**
 * Replaces the question names of a definition (`field`, `weight`, `plus`, at any depth: filters, numerator, denominator)
 * by the record keys given by `pathOf`. Names starting with `_` are computed fields and stay as they are. `missing`
 * lists the names `pathOf` does not know.
 */
export function resolveDefinition(definition: IndicatorDefinition, pathOf: (name: string) => string | null): { definition: IndicatorDefinition; missing: string[] } {
  const missing = new Set<string>();
  const one = (name: string): string => {
    if (name.startsWith("_")) return name;
    const path = pathOf(name);
    if (path === null) missing.add(name);
    return path ?? name;
  };
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk);
    if (typeof node !== "object" || node === null) return node;
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node)) {
      if (FIELD_KEYS.has(key) && typeof value === "string") out[key] = one(value);
      else if (key === "plus" && Array.isArray(value)) out[key] = value.map((v) => (typeof v === "string" ? one(v) : v));
      else out[key] = walk(value);
    }
    return out;
  };
  return { definition: walk(definition) as IndicatorDefinition, missing: [...missing].sort() };
}

export interface FormChoice {
  name: string;
  label: Record<string, string>;
}

/** Display keys read by the survey and share tables: labels of the answers and, for a short list, their order. */
export function choiceDisplay(choices: readonly FormChoice[]): { choiceLabels?: Record<string, LocalizedText>; choiceOrder?: string[] } {
  const labels: Record<string, LocalizedText> = {};
  for (const c of choices) {
    if (c.name in labels) continue;
    const fr = (c.label.fr ?? c.label.default ?? Object.values(c.label)[0] ?? c.name).trim().slice(0, 300) || c.name;
    const en = (c.label.en ?? "").trim().slice(0, 300);
    labels[c.name] = en ? { fr, en } : { fr };
  }
  const order = Object.keys(labels);
  if (!order.length) return {};
  return { choiceLabels: labels, ...(order.length <= ORDERED_CHOICES_MAX ? { choiceOrder: order } : {}) };
}

// ------------------------------------------------------------------ forms of the project

interface ProjectForm {
  id: string;
  assetUid: string;
  name: string;
  versionId: string | null;
  /** Imported from a file and not yet attached to its KoBo asset: its key will change when it is. */
  offline: boolean;
  /** Question name -> record keys of the questions bearing it (repeats left out: their answers are not record keys). */
  paths: Map<string, string[]>;
  /** Record key -> answer list of the question. */
  lists: Map<string, string>;
}

async function projectForms(db: Executor, projectId: string): Promise<ProjectForm[]> {
  const forms = await rows<{ id: string; asset_uid: string; name: string; version_id: string | null; offline: boolean }>(
    db,
    sql`SELECT id, asset_uid, name, current_version_id AS version_id, (source = 'xlsform' AND attached_at IS NULL) AS offline
        FROM forms WHERE project_id = ${projectId}::uuid ORDER BY name, id`,
  );
  const fields = await rows<{ form_id: string; name: string; path: string; choice_list: string | null }>(
    db,
    sql`SELECT f.id AS form_id, ff.name, ff.path, ff.choice_list
        FROM forms f JOIN form_fields ff ON ff.form_version_id = f.current_version_id
        WHERE f.project_id = ${projectId}::uuid AND ff.kind = 'question' AND ff.repeat_path IS NULL
        ORDER BY ff.position`,
  );
  const byForm = new Map<string, ProjectForm>(
    forms.map((f) => [f.id, { id: f.id, assetUid: f.asset_uid, name: f.name, versionId: f.version_id, offline: f.offline, paths: new Map(), lists: new Map() }]),
  );
  for (const x of fields) {
    const form = byForm.get(x.form_id);
    if (!form) continue;
    form.paths.set(x.name, [...(form.paths.get(x.name) ?? []), x.path]);
    if (x.choice_list) form.lists.set(x.path, x.choice_list);
  }
  return [...byForm.values()];
}

/** Record key of the only question with that name; null when absent or borne by several questions. */
function pathOf(form: ProjectForm, name: string): string | null {
  const paths = form.paths.get(name);
  return paths?.length === 1 ? (paths[0] as string) : null;
}

const matches = (form: ProjectForm, requires: readonly string[]) => requires.every((n) => pathOf(form, n) !== null);

export interface PackRoleStatus {
  role: string;
  label: LocalizedText;
  /** Forms of the project whose questionnaire has the questions of the role. */
  candidates: { formId: string; name: string; offline: boolean }[];
}

export interface PackStatus {
  key: string;
  label: LocalizedText;
  indicators: number;
  roles: PackRoleStatus[];
}

function roleStatus(pack: IndicatorPack, forms: ProjectForm[]): PackRoleStatus[] {
  return Object.entries(pack.forms).map(([role, spec]) => ({
    role,
    label: spec.label,
    candidates: forms.filter((f) => matches(f, spec.requires)).map((f) => ({ formId: f.id, name: f.name, offline: f.offline })),
  }));
}

/** Packs available to a project, with the forms recognised for each role (configuration: `project:update`). */
export async function listIndicatorPacks(db: Executor, user: SessionUser, projectId: string): Promise<PackStatus[]> {
  await requireProject(db, user, projectId, "project:update");
  const forms = await projectForms(db, projectId);
  return INDICATOR_PACKS.map((p) => ({ key: p.key, label: p.label, indicators: p.indicators.length, roles: roleStatus(p, forms) }));
}

// ------------------------------------------------------------------ application

export interface PackResult {
  pack: string;
  /** Form used for each role; null when no form of the project matches. */
  forms: Record<string, { formId: string; name: string } | null>;
  created: string[];
  /** Codes already present in the project: left as they are. */
  existing: string[];
  /** Not created: no form for the role (`form`), or questions absent from the questionnaire (`questions`). */
  skipped: { code: string; reason: "form" | "questions"; missing?: string[] }[];
  /** Settings written by this application: roles of the monitoring point pages, and whether the map setting was set. */
  settings: { sitePages: string[]; map: boolean };
}

function chooseForms(pack: IndicatorPack, forms: ProjectForm[], named: Record<string, string>): Record<string, ProjectForm | null> {
  for (const role of Object.keys(named)) {
    if (!(role in pack.forms)) throw new ServiceError("validation_failed", `Unknown role of the pack: ${role}`);
  }
  const chosen: Record<string, ProjectForm | null> = {};
  for (const [role, spec] of Object.entries(pack.forms)) {
    let form: ProjectForm | null = null;
    if (named[role]) {
      form = forms.find((f) => f.id === named[role]) ?? null;
      if (!form) throw new ServiceError("validation_failed", `The form named for "${role}" is not a form of the project`);
    } else {
      const candidates = forms.filter((f) => matches(f, spec.requires));
      if (candidates.length > 1) {
        throw new ServiceError("validation_failed", `Several forms of the project match "${role}": name the one to use`, {
          role,
          candidates: candidates.map((f) => ({ formId: f.id, name: f.name })),
        });
      }
      form = candidates[0] ?? null;
    }
    if (form?.offline) {
      throw new ServiceError("validation_failed", `The form "${form.name}" is not attached to KoBo yet: its key will change, attach it first`, { role, formId: form.id });
    }
    chosen[role] = form;
  }
  return chosen;
}

async function choicesOf(db: Executor, form: ProjectForm, question: string): Promise<FormChoice[]> {
  const path = pathOf(form, question);
  const list = path ? form.lists.get(path) : undefined;
  if (!list || !form.versionId) return [];
  return rows<FormChoice>(db, sql`SELECT name, label FROM form_choices WHERE form_version_id = ${form.versionId}::uuid AND list_name = ${list} ORDER BY position`);
}

type AnalyticsSettings = { sitePages?: SitePagesConfig; map?: MapSettings } & Record<string, unknown>;

export async function applyIndicatorPack(db: Db, ctx: RequestContext, input: ApplyIndicatorPackInput): Promise<PackResult> {
  const project = await requireProject(db, ctx.actor, input.projectId, "project:update");
  const pack = INDICATOR_PACKS.find((p) => p.key === input.pack);
  if (!pack) throw new ServiceError("not_found", "Unknown indicator pack");
  const chosen = chooseForms(pack, await projectForms(db, project.id), input.forms);
  const present = new Set((await rows<{ code: string }>(db, sql`SELECT code FROM indicators WHERE project_id = ${project.id}::uuid`)).map((r) => r.code));

  const result: PackResult = {
    pack: pack.key,
    forms: Object.fromEntries(Object.entries(chosen).map(([role, f]) => [role, f ? { formId: f.id, name: f.name } : null])),
    created: [],
    existing: [],
    skipped: [],
    settings: { sitePages: [], map: false },
  };

  // Each indicator is created with its own audit record; a failure half-way leaves a state that a new application completes.
  for (const spec of pack.indicators) {
    if (present.has(spec.code)) {
      result.existing.push(spec.code);
      continue;
    }
    const form = chosen[spec.form] ?? null;
    if (!form) {
      result.skipped.push({ code: spec.code, reason: "form" });
      continue;
    }
    const resolved = resolveDefinition(spec.definition, (n) => pathOf(form, n));
    if (resolved.missing.length) {
      result.skipped.push({ code: spec.code, reason: "questions", missing: resolved.missing });
      continue;
    }
    const base = createIndicatorSchema.parse({
      projectId: project.id,
      code: spec.code,
      name: spec.name,
      ...(spec.description ? { description: spec.description } : {}),
      ...(spec.unit ? { unit: spec.unit } : {}),
      formKey: form.assetUid,
      definition: resolved.definition,
      ...(spec.classification ? { classification: spec.classification } : {}),
      display: spec.display ?? {},
    });
    // Keys of `display` outside the public schema (answer labels, question type) are read by the survey and share tables.
    const choices = spec.choicesOf ? choiceDisplay(await choicesOf(db, form, spec.choicesOf)) : {};
    const display = { ...(spec.display ?? {}), ...base.display, ...choices } as typeof base.display;
    await createIndicator(db, ctx, { ...base, display });
    present.add(spec.code);
    result.created.push(spec.code);
  }

  const wanted: SitePagesConfig = {};
  for (const role of SITE_ROLES) {
    const code = pack.sitePages?.[role];
    if (code && present.has(code)) wanted[role] = code;
  }
  const bands = (pack.sitePages?.ageBands ?? []).filter((b) => present.has(b.female) && present.has(b.male));
  if (bands.length) wanted.ageBands = bands;
  if (pack.sitePages?.tables) wanted.tables = pack.sitePages.tables;
  const listed = Object.entries(chosen).flatMap(([role, f]) => (f ? [{ formKey: f.assetUid, name: pack.forms[role]?.shortName ?? f.name }] : []));
  if (listed.length) wanted.forms = listed;

  await db.transaction(async (tx) => {
    const [row] = await rows<{ settings: { analytics?: AnalyticsSettings } | null }>(tx, sql`SELECT settings FROM projects WHERE id = ${project.id}::uuid FOR UPDATE`);
    const analytics: AnalyticsSettings = row?.settings?.analytics ?? {};
    // What the project already holds wins: the pack only fills what is missing.
    const sitePages = { ...wanted, ...(analytics.sitePages ?? {}) };
    const map = analytics.map ?? pack.map;
    const added = Object.keys(wanted).filter((k) => !(k in (analytics.sitePages ?? {})));
    const mapSet = !analytics.map && Boolean(pack.map);
    if (!added.length && !mapSet) return;
    const next = { ...analytics, sitePages, ...(map ? { map } : {}) };
    await tx.execute(sql`UPDATE projects SET settings = jsonb_set(settings, '{analytics}', ${JSON.stringify(next)}::jsonb, true), updated_at = now() WHERE id = ${project.id}::uuid`);
    result.settings = { sitePages: added, map: mapSet };
    await recordAudit(tx, {
      actor: auditActor(ctx.actor),
      countryId: project.countryId,
      projectId: project.id,
      action: "project.update",
      entityType: "project",
      entityId: project.id,
      previous: { analytics: { sitePages: analytics.sitePages ?? null, map: analytics.map ?? null } },
      next: { analytics: { sitePages, map: map ?? null }, indicatorPack: pack.key },
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
  });
  return result;
}
