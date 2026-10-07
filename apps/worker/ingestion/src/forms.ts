import { and, eq, sql } from "drizzle-orm";
import { forms, formVersions, type Db, type Executor, type FormRow, type FormVersionRow } from "@mdp/db";
import { deriveSchema, diffSchemas, type DerivedSchema } from "./derive";
import { KoboClient, KoboError, type KoboAsset, type KoboContent } from "./kobo";
import { sha256, stableStringify } from "./text";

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
}

/** Upserts the forms visible to the token. Mapping to a project is a separate, human decision. */
export async function discoverForms(db: Db, kobo: KoboClient, countryId: string): Promise<DiscoveryResult> {
  const assets = await kobo.listAssets();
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
  return { total: assets.length, created, updated };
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

async function insertVersion(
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

/** Reads the asset from KoBo and records a new version when its deployed version changed. */
export async function syncFormSchema(db: Db, kobo: KoboClient, form: Pick<FormRow, "id" | "assetUid">): Promise<SchemaSyncResult> {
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
