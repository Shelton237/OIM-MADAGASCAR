"use client";

import { DataIcon } from "@/features/collection/icons";
import { ScreenFilters } from "@/features/shell/context/FilterSlotContext";
import Link from "next/link";
import { useCallback, useEffect, useId, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { DataStateBanner } from "@/features/shell/components/DataStateBanner";
import { useProjectContext } from "@/features/shell/context/ProjectContext";
import { DATA_STATES, STATE_LABEL_KEY, isDataState, type DataState } from "@/features/shell/lib/states";
import { Button } from "@/features/shell/ui/Button";
import { SelectField } from "@/features/shell/ui/Fields";
import { EmptyState, ErrorState, LoadingState } from "@/features/shell/ui/States";
import { StateTag } from "@/features/shell/ui/StateTag";
import { fetchDatasets, fetchSummary } from "./api";
import { BatchDetail } from "./BatchDetail";
import { BatchingPanel } from "./BatchingPanel";
import { BatchTable } from "./BatchTable";
import { PipelineCard, provisionalShare } from "./PipelineCard";

const PAGE_SIZE = 25;

/**
 * Validation screen (docs/design/04-validation.md, reference mock-up 06 of 25 Nov. 2026): batches by state on the left, detail with threaded comments and the
 * transitions the server allows. Filter and selected batch live in the URL (`?state=`, `?lot=`) so a batch
 * can be shared from a notification e-mail (R-VW-6).
 */
export function ValidationPage() {
  const t = useTranslations("val");
  const ts = useTranslations("state");
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const queryClient = useQueryClient();
  const { projectId, projectsLoading, rounds, roundId } = useProjectContext();
  const [offset, setOffset] = useState(0);
  const searchId = useId();
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  // The search applies shortly after typing stops, so that each keystroke is not a request.
  useEffect(() => {
    const timer = setTimeout(() => {
      setQ(search.trim());
      setOffset(0);
    }, 300);
    return () => clearTimeout(timer);
  }, [search]);
  // Round of the context bar: the batches and the counters are those whose period overlaps it ("all rounds": no limit).
  // Another project or round is another list: back to its first page (state adjusted while rendering, no effect needed).
  const scopeKey = `${projectId ?? ""}|${roundId ?? ""}`;
  const [scope, setScope] = useState(scopeKey);
  if (scope !== scopeKey) {
    setScope(scopeKey);
    setOffset(0);
  }
  const round = rounds.find((r) => r.id === roundId) ?? null;
  const from = round?.from ?? null;
  const to = round?.to ?? null;

  const stateParam = params.get("state");
  const state: DataState | "" = isDataState(stateParam) ? stateParam : "";
  const lot = params.get("lot");

  const setUrl = useCallback(
    (patch: { state?: DataState | ""; lot?: string | null }) => {
      const next = new URLSearchParams(params.toString());
      if (patch.state !== undefined) {
        if (patch.state) next.set("state", patch.state);
        else next.delete("state");
        next.delete("lot");
      }
      if (patch.lot !== undefined) {
        if (patch.lot) next.set("lot", patch.lot);
        else next.delete("lot");
      }
      const query = next.toString();
      router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
    },
    [params, pathname, router],
  );

  const summary = useQuery({
    queryKey: ["workflow", "summary", projectId, from, to],
    queryFn: ({ signal }) => fetchSummary(projectId, signal, { from, to }),
    enabled: !projectsLoading,
  });
  const list = useQuery({
    queryKey: ["workflow", "datasets", { projectId, state, offset, q, from, to }],
    queryFn: ({ signal }) => fetchDatasets({ projectId, state, q, from, to, limit: PAGE_SIZE, offset }, signal),
    placeholderData: keepPreviousData,
    enabled: !projectsLoading,
  });

  const items = list.data?.items ?? [];
  const total = list.data?.total ?? 0;
  const selectedId = lot ?? items[0]?.id ?? null;
  const share = provisionalShare(summary.data);

  const applyFilter = (next: DataState | "") => {
    setOffset(0);
    setUrl({ state: next });
  };

  return (
    <section aria-labelledby="val-title">
      <DataStateBanner share={share} />
      <div className="val-head">
        <h1 id="val-title">{t("title")}</h1>
        {share === 0 ? <StateTag state="validated" /> : null}
      </div>
      <p className="small">{t("subtitle")}</p>
      {/* Bar of the reference mock-up 06: project and round of the shell, and the way to the reports. */}
      <div className="val-bar">
        <ScreenFilters />
        <Link href="/reports" className="val-bar-link">
          {t("toReports")}
        </Link>
      </div>

      {summary.isPending && !projectsLoading ? <LoadingState rows={2} /> : null}
      {summary.data ? <PipelineCard summary={summary.data} active={state} onFilter={applyFilter} /> : null}
      {projectId && !projectsLoading ? <BatchingPanel key={projectId} projectId={projectId} /> : null}

      <div className="val-stack">
        <section className="ui-card val-master" aria-labelledby="val-list-title">
          <div className="val-card-head">
            <h2 id="val-list-title" className="val-list-title">
              <DataIcon name="layers" size={18} />
              {t("list.title")}
              {round ? <span className="small val-list-round"> · {round.label}</span> : null}
            </h2>
            <div className="val-search">
              <label className="sr-only" htmlFor={searchId}>
                {t("search.label")}
              </label>
              <input id={searchId} className="ui-input" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("search.placeholder")} maxLength={100} />
            </div>
            <SelectField label={t("filter.aria")} value={state} onChange={(e) => applyFilter(e.target.value as DataState | "")}>
              <option value="">{t("filter.all")}</option>
              {DATA_STATES.map((s) => (
                <option key={s} value={s}>
                  {ts(STATE_LABEL_KEY[s])}
                </option>
              ))}
            </SelectField>
          </div>

          {projectsLoading || list.isPending ? (
            <LoadingState />
          ) : list.isError ? (
            <ErrorState message={t("error")} onRetry={() => list.refetch()} />
          ) : items.length === 0 ? (
            <EmptyState
              action={
                q ? (
                  <Button onClick={() => setSearch("")}>{t("search.clear")}</Button>
                ) : state ? (
                  <Button onClick={() => applyFilter("")}>{t("filter.clear")}</Button>
                ) : undefined
              }
            >
              {q ? t("empty.search", { q }) : state ? t("empty.filter", { state: ts(STATE_LABEL_KEY[state]) }) : t("empty.none")}
            </EmptyState>
          ) : (
            <>
              <BatchTable items={items} selectedId={selectedId} onSelect={(id) => setUrl({ lot: id })} busy={list.isFetching} />
              <nav className="adm-pager" aria-label={t("pagination.label")}>
                <span className="small" aria-live="polite">
                  {t("pagination.range", { from: offset + 1, to: offset + items.length, total })}
                </span>
                <Button size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>
                  {t("pagination.previous")}
                </Button>
                <Button size="sm" disabled={offset + items.length >= total} onClick={() => setOffset(offset + PAGE_SIZE)}>
                  {t("pagination.next")}
                </Button>
              </nav>
            </>
          )}
        </section>

        <div className="val-detail-col">
          {selectedId ? (
            <BatchDetail
              key={selectedId}
              datasetId={selectedId}
              onRefresh={() => void queryClient.invalidateQueries({ queryKey: ["workflow"] })}
            />
          ) : (
            <EmptyState>{t("detail.select")}</EmptyState>
          )}
        </div>
      </div>
    </section>
  );
}
