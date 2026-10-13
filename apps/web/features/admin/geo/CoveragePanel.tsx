"use client";

import { useTranslations } from "next-intl";
import { useQuery } from "@tanstack/react-query";
import { ErrorState, LoadingState } from "@/features/shell/ui/States";
import { Banner } from "@/features/shell/ui/Tags";
import { adminErrorMessage } from "../errors";
import { fetchCoverage } from "./api";
import { ImportCard } from "./ImportParts";

/** Completeness of the reference (R-GEO-1, R-GEO-2, R-GEO-4): what is loaded, and what is still missing. */
export function CoveragePanel() {
  const t = useTranslations("adm.geoImport");
  const tl = useTranslations("adm.geo.level");
  const te = useTranslations("adm.errors");
  const coverage = useQuery({ queryKey: ["admin", "geo", "coverage"], queryFn: ({ signal }) => fetchCoverage(signal) });

  if (coverage.isPending) return <LoadingState />;
  if (coverage.isError) return <ErrorState message={adminErrorMessage(te, coverage.error)} onRetry={() => coverage.refetch()} />;
  const c = coverage.data;
  const empty = c.levels.every((l) => l.total === 0);
  const set = c.currentBoundarySet;

  return (
    <div className="geo-stack">
      <ImportCard title={t("coverage.unitsTitle")}>
        {set ? (
          <p className="small">{t("coverage.boundarySet", { name: set.name, source: set.source, vintage: set.vintage })}</p>
        ) : (
          <Banner tone="warning">{t("coverage.noBoundarySet")}</Banner>
        )}
        {empty ? <Banner tone="warning">{t("coverage.noUnits")}</Banner> : null}
        <div className="ui-tablewrap">
          <table className="ui-table">
            <caption className="sr-only">{t("coverage.unitsTitle")}</caption>
            <thead>
              <tr>
                <th scope="col">{t("coverage.level")}</th>
                <th scope="col" className="num">
                  {t("coverage.total")}
                </th>
                <th scope="col" className="num">
                  {t("coverage.active")}
                </th>
                <th scope="col" className="num">
                  {t("coverage.withBoundary")}
                </th>
                <th scope="col" className="num">
                  {t("coverage.withoutBoundary")}
                </th>
                <th scope="col" className="num">
                  {t("coverage.withoutCode")}
                </th>
              </tr>
            </thead>
            <tbody>
              {c.levels.map((l) => (
                <tr key={l.level}>
                  <th scope="row">{tl(l.level)}</th>
                  <td className="num">{l.total}</td>
                  <td className="num">{l.active}</td>
                  <td className="num">{l.withBoundary}</td>
                  <td className="num">{l.withoutBoundary > 0 ? <strong>{l.withoutBoundary}</strong> : l.withoutBoundary}</td>
                  <td className="num">{l.withoutCode > 0 ? <strong>{l.withoutCode}</strong> : l.withoutCode}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="small">{t("coverage.help")}</p>
      </ImportCard>
      <ImportCard title={t("coverage.sitesTitle")}>
        <dl className="geo-kv">
          <div>
            <dt>{t("coverage.sitesTotal")}</dt>
            <dd className="num">{c.sites.total}</dd>
          </div>
          <div>
            <dt>{t("coverage.sitesActive")}</dt>
            <dd className="num">{c.sites.active}</dd>
          </div>
          <div>
            <dt>{t("coverage.sitesWithoutUnit")}</dt>
            <dd className="num">{c.sites.withoutUnit}</dd>
          </div>
          <div>
            <dt>{t("coverage.sitesWithoutCoordinates")}</dt>
            <dd className="num">{c.sites.withoutCoordinates}</dd>
          </div>
        </dl>
        <p className="small">{t("coverage.sitesHelp")}</p>
      </ImportCard>
    </div>
  );
}
