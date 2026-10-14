"use client";

import { useId, useState } from "react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useProjectCan } from "@/features/shell/context/useProjectCan";
import { Button } from "@/features/shell/ui/Button";
import { CheckField, TextField } from "@/features/shell/ui/Fields";
import { EmptyState, ErrorState, LoadingState } from "@/features/shell/ui/States";
import { useToast } from "@/features/shell/ui/Toast";
import { fetchRecords, postComment, type RecordItem } from "./api";
import { commentsKey, CommentComposer } from "./CommentsPanel";
import { workflowErrorMessage } from "./errors";
import { recordValueText } from "./labels";
import { QualityFlagTags } from "./QualityFlags";

const PAGE_SIZE = 25;
/** Business answers shown per record, in column order (mirrors RECORD_ROLES of @mdp/db). */
const BUSINESS_ROLES = ["direction", "origin", "destination"] as const satisfies readonly (keyof RecordItem)[];

/** Empty business cell: a dash for the eye, words for screen readers. */
function NoValue({ label }: { label: string }) {
  return (
    <>
      <span aria-hidden="true">—</span>
      <span className="sr-only">{label}</span>
    </>
  );
}

function RecordCommentForm({ datasetId, record, onDone }: { datasetId: string; record: RecordItem; onDone: () => void }) {
  const t = useTranslations("val.records");
  const tc = useTranslations("val.comment");
  const te = useTranslations("val.errors");
  const common = useTranslations("common");
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const [field, setField] = useState("");
  const [error, setError] = useState<string | null>(null);
  const fieldId = useId();

  const send = useMutation({
    mutationFn: (body: string) =>
      postComment(datasetId, {
        body,
        level: field.trim() ? "field" : "record",
        submissionId: record.submissionId,
        fieldName: field.trim() || undefined,
      }),
    onSuccess: async () => {
      notify(tc("toast.sent"));
      onDone();
      await queryClient.invalidateQueries({ queryKey: commentsKey(datasetId) });
      await queryClient.invalidateQueries({ queryKey: ["workflow", "records", datasetId] });
    },
    onError: (e) => setError(workflowErrorMessage(te, e)),
  });

  return (
    <div className="val-record-form">
      <TextField id={fieldId} label={t("fieldName")} help={t("fieldHelp")} value={field} onChange={(e) => setField(e.target.value)} />
      <CommentComposer
        label={t("commentLabel", { record: record.submissionId.slice(0, 4) })}
        submitLabel={tc("send")}
        busy={send.isPending}
        error={error}
        autoFocus
        onSubmit={(body) => send.mutate(body)}
      />
      <Button size="sm" onClick={onDone}>
        {common("cancel")}
      </Button>
    </div>
  );
}

/**
 * Records of the batch with record and field comments. Business columns first (submission date, monitoring point,
 * direction, origin, destination; the server resolves the fields from the project configuration and the form catalog),
 * then the quality flags (ADR-0019), the record id and the comment counters. A filter keeps the records with an
 * anomaly. No respondent identity (R-NF-13).
 */
export function RecordsPanel({ datasetId, projectId }: { datasetId: string; projectId: string }) {
  const t = useTranslations("val.records");
  const tq = useTranslations("valTrust.records");
  const te = useTranslations("val.errors");
  const locale = useLocale();
  const format = useFormatter();
  const canWrite = useProjectCan("comment:write", projectId);
  const [offset, setOffset] = useState(0);
  const [onlyAnomalies, setOnlyAnomalies] = useState(false);
  const [commenting, setCommenting] = useState<string | null>(null);
  const filterId = useId();

  const records = useQuery({
    queryKey: ["workflow", "records", datasetId, offset, onlyAnomalies],
    queryFn: ({ signal }) => fetchRecords(datasetId, PAGE_SIZE, offset, signal, onlyAnomalies),
    placeholderData: keepPreviousData,
  });

  const filter = (
    <CheckField
      id={filterId}
      label={tq("onlyAnomalies")}
      checked={onlyAnomalies}
      onChange={(e) => {
        setOnlyAnomalies(e.target.checked);
        setOffset(0);
      }}
    />
  );

  if (records.isPending) return <LoadingState rows={4} />;
  if (records.isError) return <ErrorState message={te("records")} onRetry={() => records.refetch()} />;
  const items = records.data.items;
  const total = records.data.total;
  if (items.length === 0) {
    return onlyAnomalies ? (
      <div>
        {filter}
        <EmptyState>{tq("noAnomalies")}</EmptyState>
      </div>
    ) : (
      <EmptyState>{t("none")}</EmptyState>
    );
  }

  return (
    <div>
      {filter}
      <div className="ui-tablewrap">
        <table className="ui-table">
          <caption className="sr-only">{t("caption", { count: total })}</caption>
          <thead>
            <tr>
              <th scope="col">{t("col.submittedAt")}</th>
              <th scope="col">{t("col.site")}</th>
              <th scope="col">{t("col.direction")}</th>
              <th scope="col">{t("col.origin")}</th>
              <th scope="col">{t("col.destination")}</th>
              <th scope="col">{t("col.record")}</th>
              <th scope="col">{tq("col")}</th>
              <th scope="col">{t("col.comments")}</th>
              <th scope="col">{t("col.openThreads")}</th>
              <th scope="col">
                <span className="sr-only">{t("col.actions")}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {items.map((r) => (
              <tr key={r.submissionId}>
                <td>
                  {r.submittedAt ? (
                    <time dateTime={r.submittedAt}>{format.dateTime(new Date(r.submittedAt), { dateStyle: "short", timeStyle: "short" })}</time>
                  ) : (
                    <NoValue label={t("noValue")} />
                  )}
                </td>
                <td>{r.site ? <span title={r.site.code}>{r.site.name}</span> : <NoValue label={t("noValue")} />}</td>
                {BUSINESS_ROLES.map((role) => {
                  const v = r[role];
                  return <td key={role}>{v ? <span title={v.field}>{recordValueText(v, locale)}</span> : <NoValue label={t("noValue")} />}</td>;
                })}
                <td>
                  <code title={r.submissionId}>{r.submissionId.slice(0, 8)}</code>
                </td>
                <td>{r.qualityFlags?.length ? <QualityFlagTags flags={r.qualityFlags.map((flag) => ({ flag }))} /> : <NoValue label={tq("none")} />}</td>
                <td className="num">{r.commentCount}</td>
                <td className="num">{r.openThreads}</td>
                <td>
                  {canWrite ? (
                    <Button size="sm" aria-label={t("comment", { record: r.submissionId.slice(0, 4) })} onClick={() => setCommenting(r.submissionId)}>
                      {t("commentShort")}
                    </Button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <nav className="adm-pager" aria-label={t("pagination")}>
        <span className="small">{t("range", { from: offset + 1, to: offset + items.length, total })}</span>
        <Button size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>
          {t("previous")}
        </Button>
        <Button size="sm" disabled={offset + items.length >= total} onClick={() => setOffset(offset + PAGE_SIZE)}>
          {t("next")}
        </Button>
      </nav>
      {commenting ? (
        <RecordCommentForm
          datasetId={datasetId}
          record={items.find((r) => r.submissionId === commenting) as RecordItem}
          onDone={() => setCommenting(null)}
        />
      ) : null}
    </div>
  );
}
