"use client";

import { useId, useState } from "react";
import { useTranslations } from "next-intl";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useProjectCan } from "@/features/shell/context/useProjectCan";
import { Button } from "@/features/shell/ui/Button";
import { TextField } from "@/features/shell/ui/Fields";
import { EmptyState, ErrorState, LoadingState } from "@/features/shell/ui/States";
import { useToast } from "@/features/shell/ui/Toast";
import { fetchRecords, postComment, type RecordItem } from "./api";
import { commentsKey, CommentComposer } from "./CommentsPanel";
import { workflowErrorMessage } from "./errors";

const PAGE_SIZE = 25;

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

/** Records of the batch (aggregated summary only, no respondent identity, R-NF-13) with record and field comments. */
export function RecordsPanel({ datasetId, projectId }: { datasetId: string; projectId: string }) {
  const t = useTranslations("val.records");
  const te = useTranslations("val.errors");
  const canWrite = useProjectCan("comment:write", projectId);
  const [offset, setOffset] = useState(0);
  const [commenting, setCommenting] = useState<string | null>(null);

  const records = useQuery({
    queryKey: ["workflow", "records", datasetId, offset],
    queryFn: ({ signal }) => fetchRecords(datasetId, PAGE_SIZE, offset, signal),
    placeholderData: keepPreviousData,
  });

  if (records.isPending) return <LoadingState rows={4} />;
  if (records.isError) return <ErrorState message={te("records")} onRetry={() => records.refetch()} />;
  const items = records.data.items;
  const total = records.data.total;
  if (items.length === 0) return <EmptyState>{t("none")}</EmptyState>;

  return (
    <div>
      <div className="ui-tablewrap">
        <table className="ui-table">
          <caption className="sr-only">{t("caption", { count: total })}</caption>
          <thead>
            <tr>
              <th scope="col">{t("col.record")}</th>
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
                  <code>{r.submissionId.slice(0, 8)}</code>
                </td>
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
