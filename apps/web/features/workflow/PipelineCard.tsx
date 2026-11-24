"use client";

import { useFormatter, useTranslations } from "next-intl";
import { DATA_STATES, isProvisionalState, type DataState } from "@/features/shell/lib/states";
import { StateTag } from "@/features/shell/ui/StateTag";
import type { DatasetSummary } from "./api";

/** Share of submissions that are not validated or published (null when there is nothing to count). */
export function provisionalShare(summary: DatasetSummary | undefined): number | null {
  if (!summary) return null;
  let total = 0;
  let provisional = 0;
  for (const row of summary.states) {
    total += row.submissions;
    if (isProvisionalState(row.state)) provisional += row.submissions;
  }
  return total === 0 ? null : provisional / total;
}

/**
 * Counters per state. Each counter is a button that applies the matching filter, so every number leads to the
 * batches it counts (04-validation.md 5 and 9.15).
 */
export function PipelineCard({
  summary,
  active,
  onFilter,
}: {
  summary: DatasetSummary;
  active: DataState | "";
  onFilter: (state: DataState | "") => void;
}) {
  const t = useTranslations("val");
  const format = useFormatter();
  const avg = summary.avgDaysIngestToPublish;

  return (
    <section className="ui-card val-pipeline" aria-label={t("pipeline.aria")}>
      <ul className="val-counters">
        {DATA_STATES.map((state) => {
          const c = summary.states.find((r) => r.state === state) ?? { datasets: 0, submissions: 0 };
          return (
            <li key={state}>
              <button type="button" aria-pressed={active === state} onClick={() => onFilter(active === state ? "" : state)}>
                <StateTag state={state} />
                <span className="val-count num">{format.number(c.datasets)}</span>
                <span className="tiny">{t("pipeline.submissions", { count: c.submissions })}</span>
              </button>
            </li>
          );
        })}
      </ul>
      {avg !== null && avg >= 0 ? (
        <p className="small val-cycle">
          {t("cycle.after", { days: format.number(avg, { maximumFractionDigits: 1 }) })}
        </p>
      ) : null}
    </section>
  );
}
