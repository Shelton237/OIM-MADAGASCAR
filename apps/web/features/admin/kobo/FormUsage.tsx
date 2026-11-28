"use client";

import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { useQuery } from "@tanstack/react-query";
import { fetchSubmissions } from "@/features/collection/api";
import { DataIcon } from "@/features/collection/icons";
import { EmptyState, ErrorState, LoadingState } from "@/features/shell/ui/States";
import { Banner } from "@/features/shell/ui/Tags";
import { useDateTime } from "../common";
import { adminErrorMessage } from "../errors";
import { fetchCatalog, fetchFormUsage, fieldLabel, type FormNormalisation, type FormRecord, type FormUsageIndicator } from "./api";

/** Role of a question in the common model, as set in the field mapping (keys of `adm.forms.mapping.role`). */
type RoleKey = "time_field" | "place_regionField" | "place_districtField" | "place_communeField" | "place_labelField" | "place_siteField" | "place_geopointField" | "subject_countField";
/** Platform field every indicator reads through a role: the head count of a record. */
const COUNT_FIELD = "_subject_count";

function rolesOf(n: FormNormalisation | undefined): { role: RoleKey; path: string }[] {
  const out: { role: RoleKey; path: string }[] = [];
  const add = (role: RoleKey, path: string | undefined) => {
    if (path) out.push({ role, path });
  };
  add("time_field", n?.time?.field);
  add("place_regionField", n?.place?.regionField);
  add("place_districtField", n?.place?.districtField);
  add("place_communeField", n?.place?.communeField);
  add("place_labelField", n?.place?.labelField);
  add("place_siteField", n?.place?.siteField);
  add("place_geopointField", n?.place?.geopointField);
  add("subject_countField", n?.subject?.countField);
  return out;
}

export interface UsageRow {
  key: string;
  /** Question path in KoBo; null for a field computed by the platform or for "every record". */
  koboField: string | null;
  role: RoleKey | null;
  /** Field computed by the platform (code starting with "_"), shown as such. */
  platformField: string | null;
  /** "all": the role feeds every indicator (period, place, point); "records": plain counts. */
  scope: "indicators" | "all" | "records";
  indicators: FormUsageIndicator[];
}

/**
 * Rows of the "matching and usage" table, from the stored configuration only: one row per question holding a role of
 * the common model, one per record field read by an indicator, and one for the indicators that count every record.
 */
export function usageRows(n: FormNormalisation | undefined, indicators: readonly FormUsageIndicator[]): UsageRow[] {
  const roles = rolesOf(n);
  const rows: UsageRow[] = [];
  const reading = (field: string) => indicators.filter((i) => i.fields.includes(field));
  for (const { role, path } of roles) {
    const own = role === "subject_countField" ? [...new Set([...reading(path), ...reading(COUNT_FIELD)])] : reading(path);
    rows.push({ key: `role:${role}`, koboField: path, role, platformField: null, scope: role === "subject_countField" ? "indicators" : "all", indicators: own });
  }
  const covered = new Set(roles.map((r) => r.path));
  if (roles.some((r) => r.role === "subject_countField")) covered.add(COUNT_FIELD);
  const others = [...new Set(indicators.flatMap((i) => i.fields))].filter((f) => !covered.has(f)).sort();
  for (const field of others) {
    const computed = field.startsWith("_");
    rows.push({ key: `field:${field}`, koboField: computed ? null : field, role: null, platformField: computed ? field : null, scope: "indicators", indicators: reading(field) });
  }
  const counts = indicators.filter((i) => i.fields.length === 0);
  if (counts.length) rows.push({ key: "records", koboField: null, role: null, platformField: null, scope: "records", indicators: counts });
  return rows;
}

/**
 * "Data usage" of a form (reference mock-up 08): the chain form, data received, indicators, views; which question
 * feeds which indicator and where that indicator is shown; and what was received. Real relations only: an
 * information the platform does not hold is said to be unavailable.
 */
export function FormUsage({ form, onOpenTab }: { form: FormRecord; onOpenTab: (tab: "mapping" | "journal") => void }) {
  const t = useTranslations("adm.forms.usage");
  const tr = useTranslations("adm.forms.mapping.role");
  const te = useTranslations("adm.errors");
  const locale = useLocale();
  const dt = useDateTime();
  const projectId = form.projectId;
  const usage = useQuery({
    queryKey: ["admin", "forms", "usage", projectId, form.assetUid],
    queryFn: ({ signal }) => fetchFormUsage(projectId as string, form.assetUid, signal),
    enabled: Boolean(projectId),
    retry: false,
  });
  const received = useQuery({
    queryKey: ["admin", "forms", "received", projectId, form.id],
    queryFn: ({ signal }) => fetchSubmissions({ projectId: projectId as string, formId: form.id, limit: 1, offset: 0 }, signal),
    enabled: Boolean(projectId),
    retry: false,
  });
  const catalog = useQuery({ queryKey: ["admin", "forms", "catalog", form.id], queryFn: ({ signal }) => fetchCatalog(form.id, signal), retry: false });

  if (!projectId) return <EmptyState>{t("unmapped")}</EmptyState>;

  const labels = new Map((catalog.data?.items ?? []).map((f) => [f.path, fieldLabel(f.label, locale, "")]));
  const rows = usage.data ? usageRows(form.normalisation, usage.data.indicators) : [];
  const own = received.data?.forms.find((f) => f.id === form.id);
  const figure = (value: number | undefined) => (received.isSuccess ? (value ?? 0) : received.isError ? t("unknown") : "…");

  return (
    <div className="kobo-usage">
      <ol className="kobo-chain" aria-label={t("chain.label")}>
        <li data-current="true" aria-current="step">
          <DataIcon name="layers" size={20} />
          {t("chain.form")}
        </li>
        <li>
          <DataIcon name="download" size={20} />
          {t("chain.data")}
        </li>
        <li>
          <DataIcon name="chart" size={20} />
          {t("chain.indicators")}
        </li>
        <li>
          <DataIcon name="table" size={20} />
          {t("chain.views")}
        </li>
      </ol>

      <h3 id={`usage-${form.id}`}>{t("tableTitle")}</h3>
      <p className="small">{t("tableHelp")}</p>
      {usage.isPending ? (
        <LoadingState rows={3} />
      ) : usage.isError ? (
        <ErrorState message={adminErrorMessage(te, usage.error)} onRetry={() => usage.refetch()} />
      ) : rows.length === 0 ? (
        <Banner tone="warning">{t("none")}</Banner>
      ) : (
        <div className="ui-tablewrap">
          <table className="ui-table kobo-usage-table" aria-labelledby={`usage-${form.id}`}>
            <thead>
              <tr>
                <th scope="col">{t("col.kobo")}</th>
                <th scope="col">{t("col.platform")}</th>
                <th scope="col">{t("col.indicator")}</th>
                <th scope="col">{t("col.usedIn")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.key}>
                  <th scope="row">
                    {row.koboField ? (
                      <>
                        <code>{row.koboField}</code>
                        {labels.get(row.koboField) ? <span className="tiny kobo-usage-label">{labels.get(row.koboField)}</span> : null}
                      </>
                    ) : row.scope === "records" ? (
                      t("everyRecord")
                    ) : (
                      <span className="kobo-muted">{t("computed")}</span>
                    )}
                  </th>
                  <td>{row.role ? tr(row.role) : row.platformField ? <code>{row.platformField}</code> : <span className="kobo-muted">{t("noRole")}</span>}</td>
                  <td>
                    {row.scope === "all" ? <span className="kobo-usage-all">{t(`all.${row.role === "time_field" ? "time" : row.role === "place_siteField" ? "site" : "place"}`)}</span> : null}
                    {row.indicators.length > 0 ? (
                      <ul className="kobo-usage-list">
                        {row.indicators.map((i) => (
                          <li key={i.id}>{i.name}</li>
                        ))}
                      </ul>
                    ) : row.scope === "all" ? null : (
                      <span className="kobo-muted">{t("noIndicator")}</span>
                    )}
                  </td>
                  <td>
                    <UsedIn indicators={row.indicators} everywhere={row.scope === "all"} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <ul className="kobo-usage-tiles">
        <li data-tone="success">
          <span className="kobo-usage-tile-label">{t("tiles.last")}</span>
          <b>{dt(form.lastSubmissionAt)}</b>
          <span className="tiny">{t("tiles.received", { count: form.submissionCount })}</span>
        </li>
        <li data-tone="warning">
          <span className="kobo-usage-tile-label">{t("tiles.attention")}</span>
          <b>{figure(own?.attention)}</b>
          <span className="tiny">{t("tiles.attentionHelp")}</span>
        </li>
        <li data-tone="danger">
          <span className="kobo-usage-tile-label">{t("tiles.places")}</span>
          <b>{figure(own?.unresolvedPlaces)}</b>
          <span className="tiny">{t("tiles.placesHelp")}</span>
        </li>
      </ul>

      <div className="kobo-usage-foot">
        <button type="button" className="kobo-linkbtn" onClick={() => onOpenTab("journal")}>
          <DataIcon name="eye" size={18} />
          {t("seeJournal")}
        </button>
        <button type="button" className="ui-btn" data-variant="secondary" onClick={() => onOpenTab("mapping")}>
          {t("configure")}
        </button>
      </div>
    </div>
  );
}

/** Views that show the indicators of a row: dashboards the user may open, map layer, pages of a point, thresholds. */
function UsedIn({ indicators, everywhere }: { indicators: readonly FormUsageIndicator[]; everywhere: boolean }) {
  const t = useTranslations("adm.forms.usage");
  const dashboards = [...new Map(indicators.flatMap((i) => i.views.dashboards).map((d) => [d.id, d])).values()];
  const map = indicators.some((i) => i.views.map);
  const sitePages = indicators.some((i) => i.views.sitePages.length > 0);
  const thresholds = indicators.reduce((n, i) => n + i.views.thresholds, 0);
  if (!everywhere && dashboards.length === 0 && !map && !sitePages && thresholds === 0) return <span className="kobo-muted">{t("noView")}</span>;
  return (
    <ul className="kobo-usage-list">
      {everywhere ? <li>{t("view.everywhere")}</li> : null}
      {dashboards.map((d) => (
        <li key={d.id}>
          <Link href="/">{d.isDefault ? t("view.defaultDashboard") : t("view.dashboard", { name: d.name })}</Link>
        </li>
      ))}
      {map ? (
        <li>
          <Link href="/map">{t("view.map")}</Link>
        </li>
      ) : null}
      {sitePages ? (
        <li>
          <Link href="/fmp">{t("view.sitePages")}</Link>
        </li>
      ) : null}
      {thresholds > 0 ? (
        <li>
          <Link href="/admin/thresholds">{t("view.thresholds", { count: thresholds })}</Link>
        </li>
      ) : null}
    </ul>
  );
}
