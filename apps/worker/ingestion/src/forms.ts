import { and, eq, sql } from "drizzle-orm";
import { auditActor, forms, formVersions, recordAudit, ServiceError, type Db, type Executor, type FormRow, type FormVersionRow, type RequestContext } from "@mdp/db";
import { isOfflineAssetUid, KOBO_STATUS_OFFLINE, normalisationConfigSchema, OFFLINE_ASSET_PREFIX, type NormalisationConfig } from "@mdp/shared";
import { deriveSchema, diffSchemas, type DerivedSchema } from "./derive";
import { KoboClient, KoboError, type KoboAsset, type KoboContent } from "./kobo";
import { proposeNormalisation, type PresetProposal } from "./presets";
import { sha256, stableStringify } from "./text";
import { parseXlsform, XlsformError, type ChoiceListIssue, type ParsedXlsform } from "./xlsform";

/**
 * Form discovery (R-KB-1), dynamic schema (R-KB-2) and versioning (R-KB-4).
 * A version is immutable. A new KoBo version archives the previous one; both stay readable, and every submission keeps
 * the version it was collected under, so nothing historical is rewritten when a questionnaire evolves.
 */

function koboStatus(a: KoboAsset): string {
  if (a.deployment_status) return String(a.deployment_status);
  if (a.has_deployment) return a.deployment__active === false ? "archived" : "deployed";
  return "draft";
}

export interface DiscoveryResult {
  total: number;
  created: number;
  updated: number;
  /** Offline forms (XLSForm import) recognised among the assets and attached to them (ADR-0023). */
  attached: { formId: string; assetUid: string; idString: string }[];
}

/**
 * Upserts the forms visible to the token. Mapping to a project is a separate, human decision. An asset whose
 * `content.settings.id_string` is the `id_string` of a form imported from an XLSForm takes that form over (its
 * configuration, versions and data are kept) instead of creating a second one.
 */
export async function discoverForms(db: Db, kobo: KoboClient, countryId: string): Promise<DiscoveryResult> {
  const assets = await kobo.listAssets();
  const attached = await attachOfflineForms(db, kobo, countryId, assets);
  let created = 0;
  let updated = 0;
  for (const a of assets) {
    if (!a.uid) continue;
    const r = await db.execute<{ inserted: boolean }>(sql`
      INSERT INTO forms (country_id, asset_uid, xform_id_string, name, kobo_status)
      VALUES (${countryId}, ${a.uid}, ${a.uid}, ${a.name ?? a.uid}, ${koboStatus(a)})
      ON CONFLICT (country_id, asset_uid) DO UPDATE SET name = EXCLUDED.name, kobo_status = EXCLUDED.kobo_status, updated_at = now()
      RETURNING (xmax = 0) AS inserted`);
    if (r.rows[0]?.inserted) created++;
    else updated++;
  }
  return { total: assets.length, created, updated, attached };
}

// ---- Offline forms: XLSForm import and attachment to the KoBo asset (ADR-0023) ------------------------------------

/** Provisional asset uid of a form imported from an XLSForm, before the KoBo asset is known. */
export function offlineAssetUid(idString: string): string {
  return `${OFFLINE_ASSET_PREFIX}${idString}`.slice(0, 64);
}

/** `settings.id_string` of an asset content (KoBo stores `settings` as an object, older exports as a one-row array). */
export function idStringOf(content: KoboContent | null | undefined): string | null {
  const settings = content?.settings;
  const obj = Array.isArray(settings) ? settings[0] : settings;
  const v = obj && typeof obj === "object" ? (obj as Record<string, unknown>).id_string : undefined;
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

/**
 * Attaches offline forms to the KoBo assets bearing their `id_string`. The asset list does not carry the content, so
 * the detail of each asset not yet known is read only while offline forms are waiting; an asset that cannot be read
 * (403, 404) is skipped and stays an ordinary discovered form. The offline form keeps its id, configuration, versions
 * and data: only `asset_uid` (and the KoBo status) change, so the REST Service URL of the form becomes valid. The
 * indicators and the page settings that name the form by its key are moved to the new key in the same transaction.
 */
export async function attachOfflineForms(db: Db, kobo: KoboClient, countryId: string, assets?: KoboAsset[]): Promise<DiscoveryResult["attached"]> {
  const waiting = await db.execute<{ id: string; xlsform_id_string: string }>(
    sql`SELECT id, xlsform_id_string FROM forms WHERE country_id = ${countryId} AND source = 'xlsform' AND attached_at IS NULL AND xlsform_id_string IS NOT NULL`,
  );
  if (!waiting.rows.length) return [];
  const byIdString = new Map(waiting.rows.map((r) => [r.xlsform_id_string, r.id]));
  const list = assets ?? (await kobo.listAssets());
  const known = await db.execute<{ asset_uid: string }>(sql`SELECT asset_uid FROM forms WHERE country_id = ${countryId}`);
  const knownUids = new Set(known.rows.map((r) => r.asset_uid));
  const attached: DiscoveryResult["attached"] = [];
  for (const a of list) {
    if (!a.uid || knownUids.has(a.uid) || !byIdString.size) continue;
    let detail: KoboAsset;
    try {
      detail = a.content ? a : await kobo.getAsset(a.uid);
    } catch (err) {
      if (err instanceof KoboError && (err.code === "forbidden" || err.code === "not_found")) continue;
      throw err;
    }
    const idString = idStringOf(detail.content);
    const formId = idString ? byIdString.get(idString) : undefined;
    if (!idString || !formId) continue;
    await db.transaction(async (tx) => {
      await tx.execute(sql`UPDATE forms SET asset_uid = ${a.uid}, xform_id_string = ${a.uid}, kobo_status = ${koboStatus(detail)},
        name = COALESCE(NULLIF(${detail.name ?? ""}, ''), name), attached_at = now(), updated_at = now() WHERE id = ${formId}`);
      // What designates the form by its key follows it: the indicators restricted to the form (recomputed, since the
      // key is part of their scope) and the forms listed on the monitoring point pages of a project.
      const previousUid = offlineAssetUid(idString);
      await tx.execute(sql`UPDATE indicators SET form_key = ${a.uid}, version = version + 1, rebuild_pending = true, updated_at = now()
        WHERE country_id = ${countryId} AND form_key = ${previousUid}`);
      await tx.execute(sql`UPDATE projects SET settings = jsonb_set(settings, '{analytics,sitePages,forms}', (
          SELECT jsonb_agg(CASE WHEN f ->> 'formKey' = ${previousUid} THEN jsonb_set(f, '{formKey}', to_jsonb(${a.uid}::text)) ELSE f END)
          FROM jsonb_array_elements(settings #> '{analytics,sitePages,forms}') AS f))
        WHERE country_id = ${countryId} AND settings #> '{analytics,sitePages,forms}' @> jsonb_build_array(jsonb_build_object('formKey', ${previousUid}::text))`);
      await recordAudit(tx, {
        actor: null, countryId, action: "form.attach", entityType: "form", entityId: formId,
        previous: { assetUid: offlineAssetUid(idString) }, next: { assetUid: a.uid, idString },
      });
    });
    byIdString.delete(idString);
    attached.push({ formId, assetUid: a.uid, idString });
  }
  return attached;
}

export interface XlsformImportResult {
  form: { id: string; assetUid: string; name: string; created: boolean; offline: boolean };
  idString: string;
  version: { id: string; number: number; koboVersionId: string; created: boolean; changes: unknown; fieldCount: number };
  languages: string[];
  /** Choice lists to complete from KoBo (placeholder or external lists, see ChoiceListIssue). */
  choiceListIssues: ChoiceListIssue[];
  warnings: string[];
  /** Recognised questionnaire and the configuration proposed from it; `applied` when it was written to the new form. */
  preset: (PresetProposal & { applied: boolean }) | null;
}

/** XLSForm version identifier recorded as `kobo_version_id` of the imported version. */
export function xlsformVersionId(parsed: Pick<ParsedXlsform, "version" | "content">): string {
  const hash = sha256(stableStringify(parsed.content)).slice(0, 8);
  const v = (parsed.version ?? "").replace(/[^A-Za-z0-9_.-]+/g, "_").slice(0, 40);
  return `xlsform-${v ? `${v}-` : ""}${hash}`;
}

/**
 * Creates (or versions) a form from an XLSForm file, before the KoBo account exists (ADR-0023). The form gets a
 * provisional asset uid derived from the `id_string`, status `offline`, and, when created and recognised by a preset,
 * the proposed normalisation (personal questions excluded before any data arrives, R-NF-15). Re-importing the same
 * `id_string` records a new version of the same form (or nothing when the content is identical) and never touches its
 * configuration or mapping. A form already attached to KoBo accepts a new XLSForm version too (kept archived: the
 * deployed KoBo version stays the active one). Audited.
 */
export async function importXlsform(
  db: Db,
  ctx: RequestContext,
  input: { file: Buffer | Uint8Array; fileName?: string | null; applyPreset?: boolean },
): Promise<XlsformImportResult> {
  const countryId = ctx.actor.countryId;
  let parsed: ParsedXlsform;
  try {
    parsed = await parseXlsform(input.file);
  } catch (err) {
    if (err instanceof XlsformError) throw new ServiceError("validation_failed", err.message, { code: err.code });
    throw err;
  }
  const title = parsed.title || input.fileName?.replace(/\.[^.]+$/, "") || parsed.idString;
  const schema = deriveSchema(parsed.content);
  const proposal = proposeNormalisation(schema);
  const koboVersionId = xlsformVersionId(parsed);

  const out = await db.transaction(async (tx) => {
    const existing = await tx.execute<{ id: string; asset_uid: string; name: string; attached_at: Date | null }>(
      sql`SELECT id, asset_uid, name, attached_at FROM forms WHERE country_id = ${countryId} AND xlsform_id_string = ${parsed.idString}`,
    );
    let formId: string;
    let assetUid: string;
    let name: string;
    let created = false;
    let offline: boolean;
    let applied = false;
    if (existing.rows[0]) {
      formId = existing.rows[0].id;
      assetUid = existing.rows[0].asset_uid;
      name = existing.rows[0].name;
      offline = existing.rows[0].attached_at === null && isOfflineAssetUid(assetUid);
    } else {
      assetUid = offlineAssetUid(parsed.idString);
      name = title;
      offline = true;
      created = true;
      const normalisation: NormalisationConfig | null = proposal && input.applyPreset !== false ? proposal.normalisation : null;
      applied = normalisation !== null;
      const r = await tx.execute<{ id: string }>(sql`
        INSERT INTO forms (country_id, asset_uid, xform_id_string, name, kobo_status, source, xlsform_id_string, normalisation)
        VALUES (${countryId}, ${assetUid}, ${parsed.idString}, ${name}, ${KOBO_STATUS_OFFLINE}, 'xlsform', ${parsed.idString},
                ${JSON.stringify(normalisation ?? normalisationConfigSchema.parse({}))}::jsonb)
        RETURNING id`);
      formId = r.rows[0]!.id;
    }
    const v = await insertVersion(tx, { id: formId }, { koboVersionId, content: parsed.content, deployedAt: null, makeActive: offline });
    await recordAudit(tx, {
      actor: auditActor(ctx.actor), countryId, action: created ? "form.import_xlsform" : "form.import_xlsform_version", entityType: "form", entityId: formId,
      ip: ctx.ip, requestId: ctx.requestId,
      next: {
        idString: parsed.idString, fileName: input.fileName ?? null, versionId: v.version.id, versionNumber: v.version.versionNumber, versionCreated: v.created,
        preset: proposal ? { key: proposal.key, applied } : null, choiceListIssues: parsed.choiceListIssues.map((c) => c.listName),
      },
    });
    return { formId, assetUid, name, created, offline, applied, version: v };
  });
  return {
    form: { id: out.formId, assetUid: out.assetUid, name: out.name, created: out.created, offline: out.offline },
    idString: parsed.idString,
    version: {
      id: out.version.version.id, number: out.version.version.versionNumber, koboVersionId, created: out.version.created,
      changes: out.version.version.changes, fieldCount: out.version.version.fieldCount,
    },
    languages: parsed.languages,
    choiceListIssues: parsed.choiceListIssues,
    warnings: parsed.warnings,
    preset: proposal ? { ...proposal, applied: out.applied } : null,
  };
}

export interface SchemaIndex {
  /** Labels of a choice, preferred languages first. */
  choiceLabels(path: string, value: string): string[];
  schema: DerivedSchema;
}

export function buildSchemaIndex(schema: DerivedSchema): SchemaIndex {
  const listOf = new Map(schema.fields.map((f) => [f.path, f.choiceList]));
  const names = new Map<string, string>();
  for (const f of schema.fields) names.set(f.name, f.path);
  const choices = new Map<string, Record<string, string>>();
  for (const c of schema.choices) choices.set(`${c.listName}\u0000${c.name}`, c.label);
  return {
    schema,
    choiceLabels(path, value) {
      const resolvedPath = listOf.has(path) ? path : (names.get(path.split("/").at(-1) ?? "") ?? path);
      const list = listOf.get(resolvedPath);
      if (!list) return [];
      const label = choices.get(`${list}\u0000${value}`);
      if (!label) return [];
      return [label.fr, label.en, label.default, ...Object.values(label)].filter((x, i, a): x is string => !!x && a.indexOf(x) === i);
    },
  };
}

const schemaCache = new Map<string, SchemaIndex>();

/** Reads the stored field definitions of a version (immutable, hence cacheable forever). */
export async function loadSchemaIndex(db: Executor, versionId: string | null): Promise<SchemaIndex> {
  if (!versionId) return buildSchemaIndex({ fields: [], choices: [] });
  const hit = schemaCache.get(versionId);
  if (hit) return hit;
  const [v] = await db.select({ content: formVersions.content }).from(formVersions).where(eq(formVersions.id, versionId));
  const index = buildSchemaIndex(deriveSchema((v?.content ?? null) as KoboContent | null));
  if (schemaCache.size > 500) schemaCache.clear();
  schemaCache.set(versionId, index);
  return index;
}

export async function insertVersion(
  tx: Executor,
  form: { id: string },
  v: { koboVersionId: string; content: KoboContent; deployedAt: Date | null; makeActive: boolean },
): Promise<{ version: FormVersionRow; created: boolean }> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${form.id}))`);
  const existing = await tx.select().from(formVersions).where(and(eq(formVersions.formId, form.id), eq(formVersions.koboVersionId, v.koboVersionId)));
  if (existing[0]) return { version: existing[0], created: false };

  const schema = deriveSchema(v.content);
  const [active] = await tx.select().from(formVersions).where(and(eq(formVersions.formId, form.id), eq(formVersions.status, "active")));
  const compareTo = active ? deriveSchema(active.content as KoboContent) : null;
  const changes = compareTo ? diffSchemas(compareTo, schema) : null;
  const numberRow = await tx.execute<{ n: number }>(sql`SELECT COALESCE(max(version_number), 0) + 1 AS n FROM form_versions WHERE form_id = ${form.id}`);
  const versionNumber = Number(numberRow.rows[0]?.n ?? 1);
  const activate = v.makeActive || !active;
  if (activate && active) await tx.execute(sql`UPDATE form_versions SET status = 'archived', archived_at = now() WHERE id = ${active.id}`);

  const [row] = await tx
    .insert(formVersions)
    .values({
      formId: form.id, versionNumber, koboVersionId: v.koboVersionId, content: v.content,
      contentHash: sha256(stableStringify(v.content)), fieldCount: schema.fields.length, changes,
      status: activate ? "active" : "archived", deployedAt: v.deployedAt, archivedAt: activate ? null : new Date(),
    })
    .returning();
  const version = row!;
  for (const f of schema.fields) {
    await tx.execute(sql`INSERT INTO form_fields (form_version_id, path, name, kind, type, data_type, label, required, choice_list, parent_path, repeat_path, position)
      VALUES (${version.id}, ${f.path}, ${f.name}, ${f.kind}, ${f.type}, ${f.dataType}, ${JSON.stringify(f.label)}::jsonb, ${f.required}, ${f.choiceList}, ${f.parentPath}, ${f.repeatPath}, ${f.position})`);
  }
  for (const c of schema.choices) {
    await tx.execute(sql`INSERT INTO form_choices (form_version_id, list_name, name, label, position)
      VALUES (${version.id}, ${c.listName}, ${c.name}, ${JSON.stringify(c.label)}::jsonb, ${c.position})`);
  }
  if (activate) await tx.update(forms).set({ currentVersionId: version.id, updatedAt: new Date() }).where(eq(forms.id, form.id));
  return { version, created: true };
}

export interface SchemaSyncResult {
  versionId: string;
  versionNumber: number;
  koboVersionId: string;
  created: boolean;
  changes: unknown;
}

/**
 * Reads the asset from KoBo and records a new version when its deployed version changed. An offline form (XLSForm
 * import) is first attached to the asset bearing its `id_string`; when none is visible to the token yet, the call
 * fails with `not_found` and the form stays offline.
 */
export async function syncFormSchema(db: Db, kobo: KoboClient, form: Pick<FormRow, "id" | "assetUid">): Promise<SchemaSyncResult> {
  if (isOfflineAssetUid(form.assetUid)) {
    const [row] = await db.select({ countryId: forms.countryId }).from(forms).where(eq(forms.id, form.id));
    if (row) await attachOfflineForms(db, kobo, row.countryId);
    const [fresh] = await db.select({ assetUid: forms.assetUid }).from(forms).where(eq(forms.id, form.id));
    if (!fresh || isOfflineAssetUid(fresh.assetUid)) {
      throw new KoboError("not_found", "No KoBo project visible to the token has the id_string of this imported form yet", 404);
    }
    form = { id: form.id, assetUid: fresh.assetUid };
  }
  const asset = await kobo.getAsset(form.assetUid);
  const koboVersionId = String(asset.deployed_version_id ?? asset.version_id ?? "");
  if (!koboVersionId) throw new KoboError("bad_response", "The asset has no version identifier");
  const content: KoboContent = asset.content ?? {};
  const out = await db.transaction(async (tx) => {
    const r = await insertVersion(tx, form, { koboVersionId, content, deployedAt: asset.date_modified ? new Date(asset.date_modified) : null, makeActive: true });
    // Re-activate an older version if KoBo went back to it (rollback of the questionnaire).
    if (!r.created && r.version.status !== "active") {
      await tx.execute(sql`UPDATE form_versions SET status = 'archived', archived_at = now() WHERE form_id = ${form.id} AND status = 'active'`);
      await tx.execute(sql`UPDATE form_versions SET status = 'active', archived_at = NULL WHERE id = ${r.version.id}`);
      await tx.update(forms).set({ currentVersionId: r.version.id }).where(eq(forms.id, form.id));
    }
    await tx.update(forms).set({ name: asset.name || undefined, koboStatus: koboStatus(asset), updatedAt: new Date() }).where(eq(forms.id, form.id));
    return r;
  });
  return { versionId: out.version.id, versionNumber: out.version.versionNumber, koboVersionId, created: out.created, changes: out.version.changes };
}

export interface ResolvedVersion {
  versionId: string | null;
  exact: boolean;
}

/**
 * Version a submission was collected under (`__version__`). Unknown versions are fetched from KoBo and stored as
 * archived history; if that is impossible the submission is linked to the current version and flagged inexact,
 * the raw version string being kept on the row for later re-linking.
 */
export async function resolveSubmissionVersion(db: Db, kobo: KoboClient | null, form: FormRow, koboVersion: string | null): Promise<ResolvedVersion> {
  if (koboVersion) {
    const [known] = await db.select({ id: formVersions.id }).from(formVersions).where(and(eq(formVersions.formId, form.id), eq(formVersions.koboVersionId, koboVersion)));
    if (known) return { versionId: known.id, exact: true };
    if (kobo) {
      try {
        const v = await kobo.getAssetVersion(form.assetUid, koboVersion);
        if (v.content) {
          const r = await db.transaction((tx) =>
            insertVersion(tx, form, { koboVersionId: koboVersion, content: v.content as KoboContent, deployedAt: v.date_deployed ? new Date(v.date_deployed) : null, makeActive: false }),
          );
          return { versionId: r.version.id, exact: true };
        }
      } catch (err) {
        if (!(err instanceof KoboError)) throw err;
      }
    }
  }
  const [current] = await db.select({ id: forms.currentVersionId }).from(forms).where(eq(forms.id, form.id));
  return { versionId: current?.id ?? null, exact: !koboVersion };
}
