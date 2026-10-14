"use client";

import { useState } from "react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Button } from "@/features/shell/ui/Button";
import { Dialog } from "@/features/shell/ui/Dialog";
import { EmptyState, ErrorState, LoadingState } from "@/features/shell/ui/States";
import { Banner } from "@/features/shell/ui/Tags";
import { fetchRecords } from "../api/endpoints";
import { localized } from "../lib/localized";
import type { QuerySpec } from "../types";

const PAGE_SIZE = 25;

/**
 * Drill-to-data (R-DB-5): the records behind a widget, aggregated by day by default. Individual-level rows
 * are only returned by the server to callers holding the permission (R-NF-13); this dialog just shows a notice.
 */
export function DrillDialog({ title, spec, onClose }: { title: string; spec: QuerySpec; onClose: () => void }) {
  const t = useTranslations("dsb.drill");
  const locale = useLocale();
  const format = useFormatter();
  const [offset, setOffset] = useState(0);

  const query = useQuery({
    queryKey: ["dash", "records", spec, offset],
    queryFn: ({ signal }) => fetchRecords(spec, PAGE_SIZE, offset, signal),
    placeholderData: keepPreviousData,
  });
  const page = query.data;
  const total = page?.total ?? 0;

  return (
    <Dialog title={t("title", { title })} onClose={onClose}>
      {query.isPending ? (
        <LoadingState rows={4} />
      ) : query.isError ? (
        <ErrorState message={t("error")} error={query.error} onRetry={() => void query.refetch()} />
      ) : !page || page.rows.length === 0 ? (
        <EmptyState>{t("empty")}</EmptyState>
      ) : (
        <>
          <Banner tone={page.individualLevel ? "warning" : "info"}>
            {page.individualLevel ? t("individual") : t("aggregated")}
          </Banner>
          <div className="ui-tablewrap" tabIndex={0} role="region" aria-label={t("tableLabel")}>
            <table className="ui-table">
              <caption>{t("count", { from: offset + 1, to: offset + page.rows.length, total })}</caption>
              <thead>
                <tr>
                  {page.columns.map((c) => (
                    <th key={c.key} scope="col" className={c.numeric ? "num" : undefined}>
                      {localized(c.label, locale, c.key)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {page.rows.map((row, i) => (
                  <tr key={i}>
                    {page.columns.map((c) => {
                      const v = row[c.key];
                      return (
                        <td key={c.key} className={c.numeric ? "num" : undefined}>
                          {v === null || v === undefined ? "-" : typeof v === "number" ? format.number(v) : v}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="dsb-pager">
            <Button size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>
              {t("previous")}
            </Button>
            <Button size="sm" disabled={offset + PAGE_SIZE >= total} onClick={() => setOffset(offset + PAGE_SIZE)}>
              {t("next")}
            </Button>
          </div>
        </>
      )}
    </Dialog>
  );
}
