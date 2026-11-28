"use client";

import Link from "next/link";
import { useEffect, useId, useState } from "react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { isAnomalyFlag, SUBMISSION_LIST_STATES, type SubmissionListSort, type SubmissionListState } from "@mdp/shared";
import { useDateTime } from "@/features/admin/common";
import { fetchSites } from "@/features/dashboards/api/endpoints";
import { localized } from "@/features/dashboards/lib/localized";
import { Button } from "@/features/shell/ui/Button";
import { Dialog } from "@/features/shell/ui/Dialog";
import { SelectField } from "@/features/shell/ui/Fields";
import { EmptyState, ErrorState, LoadingState } from "@/features/shell/ui/States";
import { StatusTag, type Tone } from "@/features/shell/ui/Tags";
import { QualityFlagTags } from "@/features/workflow/QualityFlags";
import { fetchSubmissions, type SubmissionItem } from "./api";
import { DataIcon } from "./icons";

const PAGE = 10;
const STATE_TONE: Record<SubmissionListState, Tone> = { received: "success", to_check: "warning", unresolved: "danger", duplicate: "warning", error: "danger" };

/** Reference shown to the user: the KoBo number when there is one, else the start of the platform identifier. */
export const referenceOf = (s: Pick<SubmissionItem, "koboId" | "id">) => s.koboId ?? s.id.slice(0, 8);
const hasAnomaly = (s: SubmissionItem) => s.state === "error" || s.qualityFlags.some(isAnomalyFlag);

export interface SubmissionsPanelProps {
  projectId: string;
  /** Period of the screen, already restricted to the round in focus; null = everything. */
  window: { from: string; to: string } | null;
  canJournal: boolean;
  canGeo: boolean;
  canValidate: boolean;
}

/**
 * Submissions received for the project (reference mock-up 07): filters, search, table and detail of one submission.
 * Reception metadata and quality only, as served by GET /api/ingestion/submissions: no answer is shown here.
 * The caller gives it `key={projectId}`: another project starts with empty filters.
 */
export function SubmissionsPanel({ projectId, window, canJournal, canGeo, canValidate }: SubmissionsPanelProps) {
  const t = useTranslations("data.subs");
  const locale = useLocale();
  const dt = useDateTime();
  const searchId = useId();
  const [formId, setFormId] = useState("");
  const [siteId, setSiteId] = useState("");
  const [state, setState] = useState<SubmissionListState | "">("");
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<SubmissionListSort>("received_desc");
  // The page position belongs to one period: when the period changes, the list is back on its first page.
  const windowKey = `${window?.from ?? ""}|${window?.to ?? ""}`;
  const [pos, setPos] = useState({ windowKey, offset: 0 });
  const offset = pos.windowKey === windowKey ? pos.offset : 0;
  const goTo = (next: number) => setPos({ windowKey, offset: next });
  const [open, setOpen] = useState<SubmissionItem | null>(null);

  // The search applies shortly after typing stops, so that each keystroke is not a request.
  useEffect(() => {
    const timer = setTimeout(() => {
      setQ(search.trim());
      setPos((p) => ({ ...p, offset: 0 }));
    }, 350);
    return () => clearTimeout(timer);
  }, [search]);

  const sites = useQuery({ queryKey: ["data", "sites", projectId], queryFn: ({ signal }) => fetchSites(projectId, signal), retry: false });
  const list = useQuery({
    queryKey: ["data", "submissions", projectId, window?.from ?? null, window?.to ?? null, formId, siteId, state, q, sort, offset],
    queryFn: ({ signal }) =>
      fetchSubmissions(
        { projectId, formId: formId || undefined, siteId: siteId || undefined, state: state || undefined, q: q || undefined, from: window?.from, to: window?.to, sort, limit: PAGE, offset },
        signal,
      ),
    placeholderData: keepPreviousData,
    retry: false,
  });

  // A sortable column header: first click sorts ascending, the next one descending; the state is said by aria-sort.
  const sortHeader = (column: "reference" | "received", label: string) => {
    const active = sort.startsWith(column);
    const ascending = sort === `${column}_asc`;
    return (
      <th scope="col" aria-sort={active ? (ascending ? "ascending" : "descending") : "none"}>
        <button
          type="button"
          className="data-sort"
          onClick={() => {
            setSort((active && ascending ? `${column}_desc` : `${column}_asc`) as SubmissionListSort);
            goTo(0);
          }}
        >
          {label}
          <span aria-hidden="true">{active ? (ascending ? "▲" : "▼") : "↕"}</span>
        </button>
      </th>
    );
  };

  const page = list.data;
  const first = page && page.total > 0 ? offset + 1 : 0;
  const last = page ? Math.min(offset + page.items.length, page.total) : 0;

  return (
    <div className="data-subs">
      <div className="data-subs-filters">
        <SelectField label={t("filter.form")} value={formId} onChange={(e) => {
          setFormId(e.target.value);
          goTo(0);
        }}>
          <option value="">{t("filter.allForms")}</option>
          {(page?.forms ?? []).map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </SelectField>
        <SelectField label={t("filter.site")} value={siteId} onChange={(e) => {
          setSiteId(e.target.value);
          goTo(0);
        }}>
          <option value="">{t("filter.allSites")}</option>
          {(sites.data ?? []).map((s) => (
            <option key={s.id} value={s.id}>
              {localized(s.name, locale, s.shortName)}
            </option>
          ))}
        </SelectField>
        <SelectField label={t("filter.state")} value={state} onChange={(e) => {
          setState(e.target.value as SubmissionListState | "");
          goTo(0);
        }}>
          <option value="">{t("filter.allStates")}</option>
          {SUBMISSION_LIST_STATES.map((s) => (
            <option key={s} value={s}>
              {t(`state.${s}`)}
            </option>
          ))}
        </SelectField>
      </div>
      <div className="data-subs-tools">
        <div className="data-search">
          <label className="sr-only" htmlFor={searchId}>
            {t("search.label")}
          </label>
          <DataIcon name="search" size={18} />
          <input id={searchId} className="ui-input" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("search.placeholder")} maxLength={80} />
        </div>
        {canJournal ? (
          <a className="ui-btn" data-variant="secondary" href="#data-journal">
            <DataIcon name="list" size={18} />
            {t("journal")}
          </a>
        ) : null}
      </div>

      {list.isPending ? (
        <LoadingState rows={4} />
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : !page || page.items.length === 0 ? (
        <EmptyState>{page && page.summary.total === 0 ? t("none") : t("noMatch")}</EmptyState>
      ) : (
        <>
          <div className="ui-tablewrap" aria-busy={list.isFetching || undefined}>
            <table className="ui-table data-subs-table">
              <caption className="sr-only">{t("caption")}</caption>
              <thead>
                <tr>
                  {sortHeader("reference", t("col.reference"))}
                  <th scope="col">{t("col.form")}</th>
                  <th scope="col">{t("col.site")}</th>
                  {sortHeader("received", t("col.date"))}
                  <th scope="col">{t("col.quality")}</th>
                  <th scope="col">{t("col.state")}</th>
                  <th scope="col">{t("col.action")}</th>
                </tr>
              </thead>
              <tbody>
                {page.items.map((s) => (
                  <tr key={s.id}>
                    <th scope="row">{referenceOf(s)}</th>
                    <td>{s.form}</td>
                    <td>{s.siteCode ?? s.site ?? "-"}</td>
                    <td>{dt(s.submittedAt)}</td>
                    <td>
                      <StatusTag tone={hasAnomaly(s) ? "warning" : "success"}>{t(hasAnomaly(s) ? "quality.check" : "quality.good")}</StatusTag>
                    </td>
                    <td>
                      <StatusTag tone={STATE_TONE[s.state]}>{t(`state.${s.state}`)}</StatusTag>
                    </td>
                    <td>
                      <button type="button" className="data-view" onClick={() => setOpen(s)} aria-label={t("viewOne", { reference: referenceOf(s) })}>
                        <DataIcon name="eye" size={18} />
                        {t("view")}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="data-pager">
            <span className="small" role="status">
              {t("range", { first, last, total: page.total })}
            </span>
            <Button size="sm" disabled={offset === 0} onClick={() => goTo(Math.max(0, offset - PAGE))}>
              {t("previous")}
            </Button>
            <Button size="sm" disabled={last >= page.total} onClick={() => goTo(offset + PAGE)}>
              {t("next")}
            </Button>
          </div>
        </>
      )}

      {open ? <SubmissionDialog item={open} onClose={() => setOpen(null)} canGeo={canGeo} canValidate={canValidate} /> : null}
    </div>
  );
}

/** Detail of one submission: what the platform recorded at reception. Answers stay in the Validation screen, under its rights. */
function SubmissionDialog({ item, onClose, canGeo, canValidate }: { item: SubmissionItem; onClose: () => void; canGeo: boolean; canValidate: boolean }) {
  const t = useTranslations("data.subs");
  const dt = useDateTime();
  const format = useFormatter();
  return (
    <Dialog title={t("detail.title", { reference: referenceOf(item) })} onClose={onClose}>
      <dl className="data-kv">
        <div>
          <dt>{t("col.state")}</dt>
          <dd>
            <StatusTag tone={STATE_TONE[item.state]}>{t(`state.${item.state}`)}</StatusTag>
            <span className="data-detail-help">{t(`stateHelp.${item.state}`)}</span>
          </dd>
        </div>
        <div>
          <dt>{t("col.form")}</dt>
          <dd>{item.form}</dd>
        </div>
        <div>
          <dt>{t("col.site")}</dt>
          <dd>{item.site ? (item.siteCode ? `${item.siteCode} · ${item.site}` : item.site) : t("detail.noSite")}</dd>
        </div>
        {item.locationLabel ? (
          <div>
            <dt>{t("detail.place")}</dt>
            <dd>{item.locationLabel}</dd>
          </div>
        ) : null}
        <div>
          <dt>{t("detail.received")}</dt>
          <dd>{t("detail.receivedText", { date: dt(item.submittedAt), via: t(`via.${item.receivedVia}`) })}</dd>
        </div>
        <div>
          <dt>{t("detail.observedOn")}</dt>
          <dd>{item.observedOn ? format.dateTime(new Date(`${item.observedOn}T00:00:00Z`), { dateStyle: "medium", timeZone: "UTC" }) : "-"}</dd>
        </div>
        <div>
          <dt>{t("detail.flags")}</dt>
          <dd>{item.qualityFlags.length > 0 ? <QualityFlagTags flags={item.qualityFlags.map((flag) => ({ flag }))} /> : t("detail.noFlags")}</dd>
        </div>
        {item.completeness !== null ? (
          <div>
            <dt>{t("detail.completeness")}</dt>
            <dd>{format.number(item.completeness, { style: "percent", maximumFractionDigits: 0 })}</dd>
          </div>
        ) : null}
        <div>
          <dt>{t("detail.lot")}</dt>
          <dd>{item.datasetId ? (canValidate ? <Link href={`/validation?lot=${item.datasetId}`}>{item.datasetCode ?? t("detail.openLot")}</Link> : (item.datasetCode ?? "-")) : t("detail.noLot")}</dd>
        </div>
      </dl>
      <p className="small">{t("detail.note")}</p>
      {item.state === "unresolved" && canGeo ? (
        <p>
          <Link href="/admin/geo">{t("detail.resolve")}</Link>
        </p>
      ) : null}
    </Dialog>
  );
}
