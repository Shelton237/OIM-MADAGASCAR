import { sql } from "drizzle-orm";
import { requireProject, ServiceError, type Executor, type SessionUser } from "@mdp/db";
import { can, indicatorFields, type IndicatorDefinition, type LocalizedText } from "@mdp/shared";
import { pick, sitePagesConfig, type Locale } from "./contract";
import { rows } from "./source";

/** Roles an indicator may hold on the pages of a monitoring point (`settings.analytics.sitePages`). */
const SITE_PAGE_ROLES = ["entries", "exits", "origin", "destination", "transport", "sex", "observed"] as const;
export type SitePageRole = (typeof SITE_PAGE_ROLES)[number];

export interface FormUsageIndicator {
  id: string;
  code: string;
  name: string;
  kind: IndicatorDefinition["kind"];
  /** True when the indicator is restricted to this form; false when it reads every form of the project. */
  formOnly: boolean;
  /** Record fields the indicator reads; empty for a plain count of records. */
  fields: string[];
  views: {
    /** Dashboards the caller may open that show the indicator. */
    dashboards: { id: string; name: string; isDefault: boolean }[];
    /** Offered as a layer of the map. */
    map: boolean;
    /** Roles held on the pages of a monitoring point. */
    sitePages: SitePageRole[];
    /** Number of alert thresholds set on the indicator. */
    thresholds: number;
  };
}

/**
 * Where the data of a form are used (Forms screen, "data usage"): the active indicators of the project that read this
 * form, the record fields each one reads, and the views that show each indicator. Everything comes from the stored
 * configuration (indicator definitions, questions of the form, dashboard widgets, map flag, site pages, thresholds);
 * nothing is inferred from names. An unknown form answers 404. Needs `data:read` on the project, like the list of
 * indicators.
 */
export async function formUsage(db: Executor, user: SessionUser, projectId: string, formKey: string, locale: Locale): Promise<{ indicators: FormUsageIndicator[] }> {
  const project = await requireProject(db, user, projectId, "data:read");
  const manages = can(user, "project:update", project);
  // The form must exist in the country of the project; its questions (path or short name, in any version) tell which
  // fields of a project-wide indicator this form really has.
  const form = await rows<{ id: string }>(db, sql`SELECT id FROM forms WHERE country_id = ${project.countryId}::uuid AND asset_uid = ${formKey} LIMIT 1`);
  if (form.length === 0) throw new ServiceError("not_found", "Form not found");
  const questions = new Set(
    (
      await rows<{ path: string; name: string }>(
        db,
        sql`SELECT DISTINCT ff.path, ff.name FROM form_fields ff JOIN form_versions fv ON fv.id = ff.form_version_id WHERE fv.form_id = ${form[0]!.id}::uuid`,
      )
    ).flatMap((q) => [q.path, q.name]),
  );
  const [inds, widgets, thresholds, pages] = await Promise.all([
    rows<{ id: string; code: string; name: LocalizedText; form_key: string | null; definition: IndicatorDefinition; map_layer: boolean | null }>(
      db,
      sql`SELECT i.id, i.code, i.name, i.form_key, i.definition, (i.display->>'mapLayer')::boolean AS map_layer FROM indicators i
          WHERE i.project_id = ${projectId}::uuid AND i.status = 'active' AND (i.form_key IS NULL OR i.form_key = ${formKey})
          ORDER BY COALESCE((i.display->>'sortOrder')::int, 100), i.code`,
    ),
    // Same visibility as the dashboards themselves: default, shared, owned, or every dashboard for who configures the project.
    rows<{ id: string; name: string; is_default: boolean; indicator_id: string | null; indicator_ids: string[] | null }>(
      db,
      sql`SELECT d.id, d.name, d.is_default, w.indicator_id, w.indicator_ids FROM dashboard_widgets w JOIN dashboards d ON d.id = w.dashboard_id
          WHERE d.project_id = ${projectId}::uuid AND (d.is_default OR d.shared OR d.owner_id = ${user.id}::uuid OR ${manages})
          ORDER BY d.is_default DESC, d.name, d.id`,
    ),
    rows<{ indicator_id: string; n: number }>(db, sql`SELECT indicator_id, count(*)::int AS n FROM thresholds WHERE project_id = ${projectId}::uuid GROUP BY indicator_id`),
    sitePagesConfig(db, projectId),
  ]);

  const dashboardsOf = new Map<string, Map<string, { id: string; name: string; isDefault: boolean }>>();
  for (const w of widgets) {
    for (const indicatorId of new Set([w.indicator_id, ...(w.indicator_ids ?? [])])) {
      if (!indicatorId) continue;
      const list = dashboardsOf.get(indicatorId) ?? new Map();
      list.set(w.id, { id: w.id, name: w.name, isDefault: w.is_default });
      dashboardsOf.set(indicatorId, list);
    }
  }
  const thresholdsOf = new Map(thresholds.map((t) => [t.indicator_id, Number(t.n)]));
  const pageRoles = (code: string) => SITE_PAGE_ROLES.filter((role) => (pages as Record<string, unknown> | null)?.[role] === code);

  // An indicator restricted to this form reads its fields from it by definition. A project-wide indicator is kept
  // with the fields this form has (fields computed by the platform, prefixed "_", exist for every record); when it
  // reads questions and this form has none of them, it is not fed by this form and is left out.
  const usable = inds
    .map((i) => {
      const all = indicatorFields(i.definition);
      const fields = i.form_key !== null ? all : all.filter((field) => field.startsWith("_") || questions.has(field));
      return { i, fields, fed: i.form_key !== null || all.length === 0 || fields.length > 0 };
    })
    .filter((x) => x.fed);

  return {
    indicators: usable.map(({ i, fields }) => ({
      id: i.id,
      code: i.code,
      name: pick(i.name, locale) ?? i.code,
      kind: i.definition.kind,
      formOnly: i.form_key !== null,
      fields,
      views: {
        dashboards: [...(dashboardsOf.get(i.id)?.values() ?? [])],
        map: i.map_layer === true,
        sitePages: pageRoles(i.code),
        thresholds: thresholdsOf.get(i.id) ?? 0,
      },
    })),
  };
}
