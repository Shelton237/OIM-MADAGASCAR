"use client";

import { useRef, type KeyboardEvent } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { StateTag } from "@/features/shell/ui/StateTag";
import type { DatasetListItem } from "./api";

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
  const format = useFormatter();
  const rows = useRef<Record<string, HTMLTableRowElement | null>>({});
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
    <div className="ui-tablewrap" aria-busy={busy}>
      <table className="ui-table val-table">
        <caption className="sr-only">{t("list.caption")}</caption>
        <thead>
          <tr>
            <th scope="col">{t("col.batch")}</th>
            <th scope="col" className="hide-narrow">
              {t("col.project")}
            </th>
            <th scope="col">{t("col.period")}</th>
            <th scope="col" className="hide-narrow">
              {t("col.submissions")}
            </th>
            <th scope="col">{t("col.status")}</th>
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
                <td>
                  <strong>{item.code}</strong>
                </td>
                <td className="hide-narrow">{item.projectName}</td>
                <td>{item.periodLabel ?? "—"}</td>
                <td className="num hide-narrow">{format.number(item.submissionCount)}</td>
                <td>
                  <StateTag state={item.state} />
                </td>
                <td className="hide-narrow">
                  {item.lastAction ? (
                    <>
                      {item.lastAction.label}
                      <br />
                      <span className="tiny">
                        {format.dateTime(new Date(item.lastAction.at), { dateStyle: "medium", timeStyle: "short" })}
                        {item.lastAction.actor ? ` · ${item.lastAction.actor}` : ""}
                      </span>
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
