"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useQuery } from "@tanstack/react-query";
import { isDataState, STATE_LABEL_KEY } from "@/features/shell/lib/states";
import { EmptyState, ErrorState, LoadingState } from "@/features/shell/ui/States";
import { fetchHistory, type HistoryEvent } from "./api";
import { batchingDetails, historyActionKey, shortHash, trustDetails } from "./labels";

/** Audit timeline of a batch (R-AC-3): who moved it from which state to which, when, and why. */
export function HistoryPanel({ datasetId }: { datasetId: string }) {
  const t = useTranslations("val.history");
  const ts = useTranslations("state");
  const tb = useTranslations("val.batching");
  const tq = useTranslations("valTrust");
  const format = useFormatter();
  const history = useQuery({ queryKey: ["workflow", "history", datasetId], queryFn: ({ signal }) => fetchHistory(datasetId, signal) });

  if (history.isPending) return <LoadingState rows={3} />;
  if (history.isError) return <ErrorState message={t("error")} onRetry={() => history.refetch()} />;
  const items = history.data.items;
  if (items.length === 0) return <EmptyState>{t("none")}</EmptyState>;

  const label = (value: string | null) => (isDataState(value) ? ts(STATE_LABEL_KEY[value]) : (value ?? "-"));
  const actorOf = (e: HistoryEvent) => e.actor ?? t("system");
  const kindText = (e: HistoryEvent) => {
    const kind = trustDetails(e.details).kind;
    return kind ? tq(`kind.${kind}`) : tq("kind.unknown");
  };
  /** A batch reopened by a KoBo change after validation (ADR-0019): the reason is shown in the interface language. */
  const fromSource = (e: HistoryEvent) => trustDetails(e.details).trigger === "source_change";
  const describe = (e: HistoryEvent): string => {
    // Data trust (ADR-0019): frozen composition, change after validation, change of a batch still under work.
    if (e.action === "dataset.snapshot") {
      const d = trustDetails(e.details);
      return tq("history.snapshot", { state: label(e.to), count: d.count, hash: shortHash(d.sha256) });
    }
    if (e.action === "dataset.reopened") return tq("history.reopened", { kind: kindText(e), count: trustDetails(e.details).count });
    if (e.action === "dataset.source_changed") return tq("history.sourceChanged", { kind: kindText(e), count: trustDetails(e.details).count });
    if (e.action === "dataset.transition" && fromSource(e)) return tq("history.sourceTransition", { actor: actorOf(e), from: label(e.from), to: label(e.to) });
    // A state rebuilt from the batch itself: its earlier transitions were not journaled.
    if (e.derived) return t("derived", { to: label(e.to) });
    // Automatic batching (docs/api/workflow.md "Automatic batching"): the scheduled job has no actor.
    if (e.action === "dataset.auto_create") {
      const d = batchingDetails(e.details);
      const rule = d.period ? tb(`period.${d.period}`) : tb("period.unknown");
      const main = e.actor ? t("autoCreatedBy", { rule, actor: e.actor }) : t("autoCreated", { rule });
      return d.followUpOf ? `${main} · ${t("followUpOf", { code: d.followUpOf })}` : main;
    }
    if (e.action === "dataset.auto_attach") return t("autoAttached", { count: batchingDetails(e.details).attached });
    if (e.action === "dataset.auto_followup") {
      const d = batchingDetails(e.details);
      return t("autoFollowup", { count: d.attached, code: d.followUpCode ?? "-" });
    }
    // External regional decision (ADR-0025): the reference in the regional tool is part of the trace.
    if (e.action === "dataset.regional_decision") {
      const ref = (e.details as { externalReference?: unknown } | null)?.externalReference;
      const main = t("actionEvent", { actor: actorOf(e), action: t("action.regionalDecision") });
      return typeof ref === "string" && ref ? `${main} · ${t("regionalRef", { reference: ref })}` : main;
    }
    if (e.from && e.to) return t("event", { actor: actorOf(e), from: label(e.from), to: label(e.to) });
    const key = historyActionKey(e.action);
    if (key) return t("actionEvent", { actor: actorOf(e), action: t(`action.${key}`) });
    if (e.from || e.to) return t("event", { actor: actorOf(e), from: label(e.from), to: label(e.to) });
    return `${actorOf(e)} · ${e.action}`;
  };

  return (
    <ol className="val-timeline" aria-label={t("aria")}>
      {items.map((e, i) => (
        <li key={`${e.at}-${i}`}>
          <time dateTime={e.at} className="small">
            {format.dateTime(new Date(e.at), { dateStyle: "medium", timeStyle: "short" })}
          </time>
          <p title={e.action}>{describe(e)}</p>
          {fromSource(e) ? (
            e.action === "dataset.transition" ? <p className="small">{tq("history.sourceReason")}</p> : null
          ) : e.reason ? (
            <p className="small">{t("reason", { reason: e.reason })}</p>
          ) : null}
        </li>
      ))}
    </ol>
  );
}
