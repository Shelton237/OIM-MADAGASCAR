"use client";

import { useRef, type KeyboardEvent } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { useProjectContext } from "@/features/shell/context/ProjectContext";
import { StateTag } from "@/features/shell/ui/StateTag";
import type { DatasetListItem } from "./api";
import { lastActionKey, parseDay } from "./labels";

/** Period of a batch in words ("du 2 au 8 mars 2026") from its two days; its stored label when a day is missing. */
export function useBatchPeriod(): (item: Pick<DatasetListItem, "periodStart" | "periodEnd" | "periodLabel">) => string {
  const t = useTranslations("val");
  const format = useFormatter();
  return (item) => {
    const a = parseDay(item.periodStart);
    const b = parseDay(item.periodEnd);
    if (!a || !b) return item.periodLabel ?? "-";
    const day = (d: Date, month: boolean, year: boolean) =>
      format.dateTime(d, { day: "numeric", ...(month ? { month: "long" } : {}), ...(year ? { year: "numeric" } : {}), timeZone: "UTC" });
    const sameMonth = a.getUTCFullYear() === b.getUTCFullYear() && a.getUTCMonth() === b.getUTCMonth();
    return t("period.range", { from: day(a, !sameMonth, false), to: day(b, true, true) });
  };
}

/**
 * Batch list (master). One row is in the tab order; arrows move between rows; Enter and Space select
 * (04-validation.md 6). The selection is exposed with aria-selected and a bar on the left, not by colour alone.
 */
export function BatchTable({
  items,
  selectedId,
  onSelect,
  busy,
}: {
  items: DatasetListItem[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  busy?: boolean;
}) {
  const t = useTranslations("val");
  const tl = useTranslations("val.lastAction");
  const format = useFormatter();
  const { projects, projectId } = useProjectContext();
  // The project column only helps when the list spans several projects (no project in context).
  const showProject = !projectId;
  const rows = useRef<Record<string, HTMLTableRowElement | null>>({});
  const projectShort = (item: DatasetListItem) => projects.find((p) => p.id === item.projectId)?.code ?? item.projectName;
  const period = useBatchPeriod();
  const lastLabel = (item: DatasetListItem) => {
    const action = item.lastAction;
    if (!action) return null;
    const key = lastActionKey(action.label);
    if (!key) return action.label;
    return action.actor ? tl(`${key}By`, { actor: action.actor }) : tl(key);
  };
  const tabbable = items.some((i) => i.id === selectedId) ? selectedId : (items[0]?.id ?? null);

  function onKeyDown(event: KeyboardEvent<HTMLTableRowElement>, index: number) {
    const item = items[index];
    if (!item) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onSelect(item.id);
      return;
    }
    const move = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (!move) return;
    event.preventDefault();
    const next = items[index + move];
    if (next) rows.current[next.id]?.focus();
  }

  return (
    <div className="ui-tablewrap val-tablewrap" aria-busy={busy}>
      <table className="ui-table val-table">
        <caption className="sr-only">{t("list.caption")}</caption>
        <thead>
          <tr>
            <th scope="col">{t("col.batch")}</th>
            <th scope="col">{t("col.status")}</th>
            {showProject ? (
              <th scope="col" className="hide-narrow">
                {t("col.project")}
              </th>
            ) : null}
            <th scope="col">{t("col.period")}</th>
            <th scope="col" className="r hide-narrow">
              {t("col.submissions")}
            </th>
            <th scope="col" className="hide-narrow">
              {t("col.lastAction")}
            </th>
          </tr>
        </thead>
        <tbody>
          {items.map((item, index) => {
            const selected = item.id === selectedId;
            return (
              <tr
                key={item.id}
                ref={(node) => {
                  rows.current[item.id] = node;
                }}
                tabIndex={item.id === tabbable ? 0 : -1}
                aria-selected={selected}
                data-selected={selected}
                onClick={() => onSelect(item.id)}
                onKeyDown={(e) => onKeyDown(e, index)}
              >
                <td className="val-code">
                  <strong>{item.code}</strong>
                </td>
                <td>
                  <StateTag state={item.state} />
                </td>
                {showProject ? (
                  <td className="hide-narrow" title={item.projectName}>
                    {projectShort(item)}
                  </td>
                ) : null}
                <td>{period(item)}</td>
                <td className="r num hide-narrow">{format.number(item.submissionCount)}</td>
                <td className="hide-narrow">
                  {item.lastAction ? (
                    <>
                      <span title={item.lastAction.label}>{lastLabel(item)}</span>
                      <br />
                      <span className="tiny">{format.dateTime(new Date(item.lastAction.at), { dateStyle: "medium", timeStyle: "short" })}</span>
                    </>
                  ) : (
                    <span className="small">&mdash;</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
