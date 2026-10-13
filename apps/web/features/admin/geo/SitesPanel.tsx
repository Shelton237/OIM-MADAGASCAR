"use client";

import { useEffect, useMemo, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/features/shell/ui/Button";
import { FormError, TextField } from "@/features/shell/ui/Fields";
import { EmptyState, ErrorState, LoadingState } from "@/features/shell/ui/States";
import { Banner, StatusTag } from "@/features/shell/ui/Tags";
import { adminErrorMessage } from "../errors";
import { createSite, fetchAllSites, fetchSites, fetchUnitCodes, updateSite, type SiteRecord } from "./api";
import { parseCsv, type CsvTable } from "./csv";
import {
  SITE_FIELDS, buildSitesFromCsv, guessSiteMapping, planSites, readCsvText, type RowIssue, type SiteMapping, type SitePlanItem,
} from "./import-model";
import { ColumnMapping, CsvPreview, FilePicker, ImportCard, ImportProgress, IssueList, ResultCounts } from "./ImportParts";
import { SiteDialog } from "./SiteDialog";

const PAGE = 50;

function SitesList({ canManage }: { canManage: boolean }) {
  const t = useTranslations("adm.geoImport");
  const te = useTranslations("adm.errors");
  const format = useFormatter();
  const [q, setQ] = useState("");
  const [term, setTerm] = useState("");
  const [offset, setOffset] = useState(0);
  const [editing, setEditing] = useState<SiteRecord | "new" | null>(null);

  useEffect(() => {
    const id = window.setTimeout(() => {
      setTerm(q.trim());
      setOffset(0);
    }, 300);
    return () => window.clearTimeout(id);
  }, [q]);

  const sites = useQuery({
    queryKey: ["admin", "geo", "sites", term, offset],
    queryFn: ({ signal }) => fetchSites({ q: term || undefined, limit: PAGE, offset }, signal),
    placeholderData: keepPreviousData,
  });
  const coord = (v: number) => format.number(v, { maximumFractionDigits: 5 });

  return (
    <ImportCard title={t("sites.title")}>
      <div className="geo-toolbar">
        <TextField label={t("sites.search")} type="search" value={q} onChange={(e) => setQ(e.target.value)} />
        {canManage ? (
          <Button variant="primary" onClick={() => setEditing("new")}>
            {t("sites.add")}
          </Button>
        ) : null}
      </div>
      {sites.isPending ? (
        <LoadingState />
      ) : sites.isError ? (
        <ErrorState message={adminErrorMessage(te, sites.error)} onRetry={() => sites.refetch()} />
      ) : sites.data.items.length === 0 ? (
        <EmptyState>{t("sites.empty")}</EmptyState>
      ) : (
        <>
          <div className="ui-tablewrap">
            <table className="ui-table">
              <caption className="sr-only">{t("sites.title")}</caption>
              <thead>
                <tr>
                  <th scope="col">{t("sites.field.code")}</th>
                  <th scope="col">{t("sites.field.name")}</th>
                  <th scope="col">{t("sites.field.type")}</th>
                  <th scope="col" className="hide-narrow">
                    {t("sites.coordinates")}
                  </th>
                  <th scope="col">{t("sites.field.unit")}</th>
                  <th scope="col">{t("sites.state")}</th>
                  {canManage ? (
                    <th scope="col">
                      <span className="sr-only">{t("sites.actions")}</span>
                    </th>
                  ) : null}
                </tr>
              </thead>
              <tbody>
                {sites.data.items.map((s) => (
                  <tr key={s.id}>
                    <td>
                      <code>{s.code}</code>
                    </td>
                    <td>{s.name}</td>
                    <td>{t(`siteType.${s.type}`)}</td>
                    <td className="hide-narrow num">
                      {s.latitude === 0 && s.longitude === 0 ? t("sites.noCoordinates") : `${coord(s.latitude)}, ${coord(s.longitude)}`}
                    </td>
                    <td>
                      {s.unitName ?? "-"}
                      <span className="tiny"> · {t(`sites.assignment.${s.unitAssignment}`)}</span>
                    </td>
                    <td>
                      <StatusTag tone={s.active ? "success" : "neutral"}>{s.active ? t("sites.active") : t("sites.inactive")}</StatusTag>
                    </td>
                    {canManage ? (
                      <td>
                        <Button size="sm" aria-label={t("sites.editFor", { name: s.name })} onClick={() => setEditing(s)}>
                          {t("sites.edit")}
                        </Button>
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <nav className="adm-pager" aria-label={t("sites.pagination")}>
            <span className="small">{t("sites.count", { from: offset + 1, to: offset + sites.data.items.length, total: sites.data.total })}</span>
            <Button size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>
              {t("previous")}
            </Button>
            <Button size="sm" disabled={offset + sites.data.items.length >= sites.data.total} onClick={() => setOffset(offset + PAGE)}>
              {t("next")}
            </Button>
          </nav>
        </>
      )}
      {editing ? <SiteDialog site={editing === "new" ? null : editing} onClose={() => setEditing(null)} /> : null}
    </ImportCard>
  );
}

interface SitesOutcome {
  created: number;
  updated: number;
  unchanged: number;
  failed: RowIssue[];
}

/** CSV import of sites with the same reader as the units: a known code updates the site, a new code creates one. */
function SitesImport() {
  const t = useTranslations("adm.geoImport");
  const te = useTranslations("adm.errors");
  const queryClient = useQueryClient();
  const [loaded, setLoaded] = useState<{ name: string; table: CsvTable; legacyEncoding: boolean } | null>(null);
  const [mapping, setMapping] = useState<SiteMapping | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [final, setFinal] = useState<SitesOutcome | null>(null);

  const reference = useQuery({
    queryKey: ["admin", "geo", "sites-import-reference"],
    queryFn: async ({ signal }) => {
      const [sites, codes] = await Promise.all([fetchAllSites(signal), fetchUnitCodes(undefined, signal)]);
      return { sites, codes: codes.items };
    },
    enabled: loaded !== null,
  });

  const build = useMemo(() => (loaded && mapping ? buildSitesFromCsv(loaded.table, mapping) : null), [loaded, mapping]);
  const plan: SitePlanItem[] | null = useMemo(
    () => (build && reference.data ? planSites(build.rows, reference.data.sites, reference.data.codes) : null),
    [build, reference.data],
  );
  const missingRequired = mapping !== null && (["code", "name", "latitude", "longitude"] as const).some((f) => mapping[f] < 0);
  const count = (a: SitePlanItem["action"]) => plan?.filter((p) => p.action === a).length ?? 0;
  const issues = useMemo(
    () => [...(build?.issues ?? []), ...(plan ?? []).flatMap((p) => (p.action === "error" ? [p.issue] : []))].sort((a, b) => a.line - b.line),
    [build, plan],
  );
  const changes = count("create") + count("update");
  const busy = progress !== null;

  async function onFile(file: File) {
    setReadError(null);
    setFinal(null);
    setLoaded(null);
    try {
      const { text, legacyEncoding } = await readCsvText(file);
      const table = parseCsv(text);
      if (table.rows.length === 0) {
        setReadError(t("noRows"));
        return;
      }
      setMapping(guessSiteMapping(table.headers));
      setLoaded({ name: file.name, table, legacyEncoding });
    } catch {
      setReadError(t("readFailed"));
    }
  }

  const apply = useMutation({
    mutationFn: async (items: SitePlanItem[]) => {
      const todo = items.filter((p) => p.action === "create" || p.action === "update");
      const out: SitesOutcome = { created: 0, updated: 0, unchanged: items.filter((p) => p.action === "unchanged").length, failed: [] };
      setProgress({ done: 0, total: todo.length });
      for (let i = 0; i < todo.length; i++) {
        const p = todo[i]!;
        try {
          if (p.action === "create") {
            const d = p.draft;
            await createSite({
              code: d.code,
              name: d.name,
              type: d.type,
              latitude: d.latitude,
              longitude: d.longitude,
              ...(p.unitId ? { unitId: p.unitId } : {}),
              ...(d.iomCode ? { iomCode: d.iomCode } : {}),
              ...(d.dhis2OrgUnitId ? { dhis2OrgUnitId: d.dhis2OrgUnitId } : {}),
            });
            out.created++;
          } else if (p.action === "update") {
            await updateSite(p.siteId, p.patch);
            out.updated++;
          }
        } catch (e) {
          out.failed.push({ line: p.draft.line, key: "serverRejected", value: adminErrorMessage(te, e) });
        }
        setProgress({ done: i + 1, total: todo.length });
      }
      return out;
    },
    onSuccess: async (out) => {
      setFinal(out);
      setProgress(null);
      await queryClient.invalidateQueries({ queryKey: ["admin", "geo"] });
    },
    onError: () => setProgress(null),
  });

  return (
    <ImportCard title={t("sites.importTitle")}>
      <p className="small">{t("sites.importIntro")}</p>
      <FilePicker label={t("sites.importFile")} help={t("sites.importFileHelp")} accept=".csv,.txt,text/csv" onFile={onFile} error={readError} disabled={busy} />
      {loaded && mapping ? (
        <>
          <p className="small">{t("sites.read", { name: loaded.name, count: loaded.table.rows.length })}</p>
          {loaded.legacyEncoding ? <Banner tone="warning">{t("legacyEncoding")}</Banner> : null}
          {loaded.table.unterminatedQuoteLine ? <Banner tone="warning">{t("unterminatedQuote", { line: loaded.table.unterminatedQuoteLine })}</Banner> : null}
          <CsvPreview table={loaded.table} />
          <ColumnMapping
            fields={SITE_FIELDS}
            headers={loaded.table.headers}
            mapping={mapping}
            label={(f) => t(`sites.field.${f}`)}
            required={["code", "name", "latitude", "longitude"]}
            onChange={setMapping}
          />
          {missingRequired ? <FormError>{t("sites.mappingRequired")}</FormError> : null}
          {reference.isError ? <ErrorState message={adminErrorMessage(te, reference.error)} onRetry={() => reference.refetch()} /> : null}
          {reference.isPending ? (
            <p className="small" role="status">
              {t("sites.loadingReference")}
            </p>
          ) : null}
          {plan && build && !missingRequired ? (
            <>
              <ResultCounts
                title={t("sites.planTitle")}
                items={[
                  { label: t("result.toCreate"), value: count("create") },
                  { label: t("result.toUpdate"), value: count("update") },
                  { label: t("result.unchanged"), value: count("unchanged") },
                  { label: t("result.skipped"), value: build.rejected + count("error") },
                ]}
              />
              <IssueList issues={issues} title={t("issuesTitle", { count: issues.length })} />
              <div className="geo-actions">
                <Button variant="primary" disabled={busy || changes === 0} aria-busy={busy} onClick={() => apply.mutate(plan)}>
                  {t("sites.confirm", { count: changes })}
                </Button>
              </div>
            </>
          ) : null}
        </>
      ) : null}
      {progress ? <ImportProgress done={progress.done} total={progress.total} /> : null}
      {final ? (
        <>
          {final.failed.length ? <FormError>{t("sites.partial", { count: final.failed.length })}</FormError> : <Banner tone="success">{t("sites.done")}</Banner>}
          <ResultCounts
            title={t("resultTitle")}
            items={[
              { label: t("result.created"), value: final.created },
              { label: t("result.updated"), value: final.updated },
              { label: t("result.unchanged"), value: final.unchanged },
              { label: t("result.failed"), value: final.failed.length },
            ]}
          />
          <IssueList issues={final.failed} title={t("serverIssuesTitle", { count: final.failed.length })} />
        </>
      ) : null}
    </ImportCard>
  );
}

/** Monitoring sites: list for everyone with access to the section, creation, edition and CSV import for administrators. */
export function SitesPanel({ canManage }: { canManage: boolean }) {
  return (
    <div className="geo-stack">
      <SitesList canManage={canManage} />
      {canManage ? <SitesImport /> : null}
    </div>
  );
}
