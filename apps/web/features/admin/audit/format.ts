/** Pure helpers of the audit log screen: action categories, readable entity names and compact value diffs. */

export type ActionCategory = "auth" | "users" | "reports" | "forms" | "alerts" | "validation" | "demo" | "other";

export const CATEGORY_ORDER: readonly ActionCategory[] = ["auth", "users", "reports", "forms", "alerts", "validation", "demo", "other"];

/** Actions offered by the filter, by category. Any other code still displays (raw code as fallback). */
export const ACTIONS_BY_CATEGORY: Record<ActionCategory, readonly string[]> = {
  auth: ["auth.login", "auth.login_failed", "auth.account_locked", "auth.logout", "auth.password_change"],
  users: ["user.create", "user.update", "user.disable", "user.enable", "user.password_reset", "membership.grant", "membership.revoke", "project.create", "settings.auth_policy.update", "settings.disclaimer.update"],
  reports: ["report.create", "report.generate.request", "report.generate.complete", "report.generate.failed", "report.download", "report.section.save", "report_template.upload", "report_template.update", "ai.provider.update", "ai.project.toggle", "ai.payload.send"],
  forms: ["form.map", "form.update", "form.reprocess", "forms.discover", "connector.update", "connector.webhook_secret.rotate", "catchup.run", "quarantine.resolve", "geo.alias.add", "geo.alias.remove", "geo.unit.create", "geo.unit.update", "geo.units.import", "geo.site.create", "geo.site.update", "geo.boundaries.import"],
  alerts: ["threshold.create", "threshold.update", "threshold.delete", "alert.acknowledge"],
  validation: ["dataset.create", "dataset.transition", "dataset.record_corrected", "dataset.submissions_attach", "comment.create", "workflow.config_update"],
  demo: ["demo.seed", "demo.reset"],
  other: ["audit.export", "analytics.export", "analytics.drilldown_records", "dashboard.create", "dashboard.update", "dashboard.delete", "indicator.create", "indicator.update", "indicator.archive", "export_target.create", "export_target.update", "export_target.test", "export_mapping.replace", "export_unit_mapping.replace", "export.artifact.download", "notification_preferences.update"],
};

/** Object types of the filter list (the API stores the type as free text). */
export const ENTITY_TYPES = ["user", "membership", "project", "settings", "report", "report_template", "form", "dataset", "threshold", "alert", "connector", "indicator", "geo_unit", "export_target", "audit_log"] as const;

/** Translation key (under `adm.audit.actionLabel`) of an action code: dots become underscores. */
export function actionKey(action: string): string {
  return action.replace(/\./g, "_");
}

/** Keys that carry no information for a reader (technical flags and bookkeeping). */
const NOISE = new Set(["mfaPending", "requestId", "updatedAt", "version"]);

export interface Change {
  key: string;
  from: unknown;
  to: unknown;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Fields whose value differs between the two states, noise removed. A scalar or list becomes a single unnamed change. */
export function diffValues(previous: unknown, next: unknown): Change[] {
  if (!isRecord(previous) && !isRecord(next)) {
    if (previous == null && next == null) return [];
    return [{ key: "", from: previous ?? null, to: next ?? null }];
  }
  const a = isRecord(previous) ? previous : {};
  const b = isRecord(next) ? next : {};
  const keys = Array.from(new Set([...Object.keys(a), ...Object.keys(b)])).filter((k) => !NOISE.has(k));
  return keys
    .filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]))
    .map((k) => ({ key: k, from: k in a ? a[k] : null, to: k in b ? b[k] : null }));
}

/** Short text of a value for a diff line. */
export function shortValue(v: unknown, max = 36): string {
  let text: string;
  if (v === null || v === undefined) text = "-";
  else if (typeof v === "string") text = v;
  else if (typeof v === "number" || typeof v === "boolean") text = String(v);
  else text = JSON.stringify(v);
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** True when a value would be cut by `shortValue`. */
export function isLong(v: unknown, max = 36): boolean {
  return shortValue(v, Number.MAX_SAFE_INTEGER).length > max;
}

const NAME_KEYS = ["email", "title", "name", "label", "code"] as const;

/** Readable name of the object an event is about, taken from the recorded values (the API gives no join). */
export function entityName(previous: unknown, next: unknown): string | null {
  for (const source of [next, previous]) {
    if (!isRecord(source)) continue;
    for (const k of NAME_KEYS) {
      const v = source[k];
      if (typeof v === "string" && v.trim()) return v;
    }
  }
  return null;
}

export function shortId(id: string | null): string | null {
  return id ? id.slice(0, 8) : null;
}

export function categoryOf(action: string): ActionCategory {
  for (const c of CATEGORY_ORDER) if (ACTIONS_BY_CATEGORY[c].includes(action)) return c;
  if (action.startsWith("auth.")) return "auth";
  if (action.startsWith("user.") || action.startsWith("membership.")) return "users";
  if (action.startsWith("report") || action.startsWith("ai.")) return "reports";
  if (action.startsWith("form") || action.startsWith("geo.") || action.startsWith("connector.")) return "forms";
  if (action.startsWith("threshold.") || action.startsWith("alert.")) return "alerts";
  if (action.startsWith("dataset.")) return "validation";
  if (action.startsWith("demo.")) return "demo";
  return "other";
}
