"use client";

import { useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { useQuery } from "@tanstack/react-query";
import { StateTag } from "@/features/shell/ui/StateTag";
import { Button } from "@/features/shell/ui/Button";
import { Banner } from "@/features/shell/ui/Tags";
import { ErrorState, LoadingState } from "@/features/shell/ui/States";
import { Tabs } from "@/features/shell/ui/Tabs";
import { fetchDataset } from "./api";
import { ActionBar } from "./ActionBar";
import { useBatchPeriod } from "./BatchTable";
import { CommentsPanel } from "./CommentsPanel";
import { isConflict } from "./errors";
import { HistoryPanel } from "./HistoryPanel";
import { shortHash } from "./labels";
import { QualityFlagTags } from "./QualityFlags";
import { RecordsPanel } from "./RecordsPanel";

type TabId = "exchanges" | "records" | "history";

export const datasetKey = (id: string) => ["workflow", "dataset", id] as const;

/** Shown in the header: the most frequent flags, the rest stays in the Records tab. */
const HEADER_FLAGS = 6;

/**
 * Detail of one batch: state, message, data trust (anomalies, frozen composition, change after validation, ADR-0019),
 * discussion, records, history and the actions the server allows.
 */
export function BatchDetail({ datasetId, onRefresh }: { datasetId: string; onRefresh: () => void }) {
  const t = useTranslations("val");
  const tq = useTranslations("valTrust");
  const format = useFormatter();
  const [tab, setTab] = useState<TabId>("exchanges");
  const [conflict, setConflict] = useState(false);
  const period = useBatchPeriod();

  const detail = useQuery({
    queryKey: datasetKey(datasetId),
    queryFn: ({ signal }) => fetchDataset(datasetId, signal),
    // The detail refreshes by itself so a change made by someone else shows up (04-validation.md 5).
    refetchInterval: 30_000,
  });

  if (detail.isPending) return <LoadingState rows={6} />;
  if (detail.isError) {
    return <ErrorState message={isConflict(detail.error) ? t("conflict") : t("errors.detail")} onRetry={() => detail.refetch()} />;
  }
  const d = detail.data;
  const locked = d.state === "published" || d.state === "rejected";
  const changedAt = d.changedAfterValidationAt ? new Date(d.changedAfterValidationAt) : null;
  const frozenAt = d.frozenAt ? new Date(d.frozenAt) : null;
  const mismatch = Boolean(frozenAt && d.composition && d.composition.matchesSnapshot === false);

  return (
    <article className="ui-card val-detail" aria-labelledby="val-detail-title">
      <header className="val-detail-head">
        <h2 id="val-detail-title">{d.code}</h2>
        <StateTag state={d.state} />
      </header>
      <dl className="val-facts">
        <div>
          <dt>{t("detail.project")}</dt>
          <dd>{d.projectName}</dd>
        </div>
        <div>
          <dt>{t("col.period")}</dt>
          <dd>{period(d)}</dd>
        </div>
        <div>
          <dt>{t("detail.submissions")}</dt>
          <dd className="num">{format.number(d.submissionCount)}</dd>
        </div>
        {d.sources && d.sources.length > 0 ? (
          <div>
            <dt>{t("detail.sources")}</dt>
            <dd>{d.sources.join(", ")}</dd>
          </div>
        ) : null}
      </dl>

      {conflict ? (
        <Banner tone="warning">
          <p role="alert">{t("conflict")}</p>
          <Button
            size="sm"
            onClick={async () => {
              setConflict(false);
              await detail.refetch();
              onRefresh();
            }}
          >
            {t("conflictReload")}
          </Button>
        </Banner>
      ) : null}

      {changedAt ? (
        <Banner tone="warning">
          <p>{tq("banner.changed", { date: format.dateTime(changedAt, { dateStyle: "medium", timeStyle: "short" }) })}</p>
        </Banner>
      ) : null}
      {mismatch ? (
        <Banner tone="danger">
          <p>{tq("banner.mismatch")}</p>
        </Banner>
      ) : null}

      <dl className="val-kv">
        <dt>{t("detail.state")}</dt>
        <dd>
          {d.note ?? t(`detail.stateNote.${d.state}`)}
          {locked ? <span className="small"> {t("detail.locked")}</span> : null}
        </dd>
        {d.blockers.map((b) => (
          <div key={b.code} className="val-kv-row">
            <dt>{t("detail.blockers")}</dt>
            <dd>{b.code === "four_eyes" ? t("blocked.fourEyes") : t("blocked.threads", { count: b.count })}</dd>
          </div>
        ))}
        <dt>{t("detail.export")}</dt>
        <dd>{d.exportable ? t("detail.exportable") : t("detail.notExportable")}</dd>
        {d.anomalies ? (
          <div className="val-kv-row">
            <dt>{tq("detail.anomalies")}</dt>
            <dd>
              <span>{tq("detail.anomalyRecords", { count: d.anomalies.records })}</span>{" "}
              <QualityFlagTags flags={d.anomalies.byFlag.slice(0, HEADER_FLAGS)} />
            </dd>
          </div>
        ) : null}
        <dt>{tq("detail.composition")}</dt>
        <dd>
          {frozenAt ? (
            <>
              {tq("detail.frozen", { date: format.dateTime(frozenAt, { dateStyle: "medium" }), count: d.composition?.count ?? d.submissionCount })}{" "}
              {d.compositionSha256 ? (
                <code title={tq("detail.hash", { hash: d.compositionSha256 })}>{shortHash(d.compositionSha256)}</code>
              ) : null}
            </>
          ) : (
            tq("detail.notFrozen")
          )}
        </dd>
      </dl>

      <Tabs
        label={t("tabs.aria")}
        value={tab}
        onChange={setTab}
        tabs={[
          { id: "records", label: t("tab.records") },
          { id: "exchanges", label: t("tab.exchanges") },
          { id: "history", label: t("tab.history") },
        ]}
      >
        {tab === "exchanges" ? <CommentsPanel datasetId={d.id} projectId={d.projectId} /> : null}
        {tab === "records" ? <RecordsPanel datasetId={d.id} projectId={d.projectId} /> : null}
        {tab === "history" ? <HistoryPanel datasetId={d.id} /> : null}
      </Tabs>

      {/* Actions at the foot of the batch, as in the reference mock-up; what is offered is still what the server allows. */}
      <div className="val-actionband">
        <p className="val-actionband-title">{t("actions.heading")}</p>
        <ActionBar dataset={d} onConflict={() => setConflict(true)} />
      </div>
    </article>
  );
}
