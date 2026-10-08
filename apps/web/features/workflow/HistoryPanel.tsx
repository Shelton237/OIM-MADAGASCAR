"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useQuery } from "@tanstack/react-query";
import { isDataState, STATE_LABEL_KEY } from "@/features/shell/lib/states";
import { EmptyState, ErrorState, LoadingState } from "@/features/shell/ui/States";
import { fetchHistory } from "./api";

/** Audit timeline of a batch (R-AC-3): who moved it from which state to which, when, and why. */
export function HistoryPanel({ datasetId }: { datasetId: string }) {
  const t = useTranslations("val.history");
  const ts = useTranslations("state");
  const format = useFormatter();
  const history = useQuery({ queryKey: ["workflow", "history", datasetId], queryFn: ({ signal }) => fetchHistory(datasetId, signal) });

  if (history.isPending) return <LoadingState rows={3} />;
  if (history.isError) return <ErrorState message={t("error")} onRetry={() => history.refetch()} />;
  const items = history.data.items;
  if (items.length === 0) return <EmptyState>{t("none")}</EmptyState>;

  const label = (value: string | null) => (isDataState(value) ? ts(STATE_LABEL_KEY[value]) : (value ?? "-"));

  return (
    <ol className="val-timeline" aria-label={t("aria")}>
      {items.map((e, i) => (
        <li key={`${e.at}-${i}`}>
          <time dateTime={e.at} className="small">
            {format.dateTime(new Date(e.at), { dateStyle: "medium", timeStyle: "short" })}
          </time>
          <p>
            {e.from || e.to
              ? t("event", { actor: e.actor ?? t("system"), from: label(e.from), to: label(e.to) })
              : `${e.actor ?? t("system")} · ${e.action}`}
          </p>
          {e.reason ? <p className="small">{t("reason", { reason: e.reason })}</p> : null}
        </li>
      ))}
    </ol>
  );
}
