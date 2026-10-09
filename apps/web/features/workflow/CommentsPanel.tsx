"use client";

import { useId, useState, type KeyboardEvent } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isRole } from "@mdp/shared";
import { useProjectCan } from "@/features/shell/context/useProjectCan";
import { ROLE_LABEL_KEY } from "@/features/shell/lib/roles";
import { Button } from "@/features/shell/ui/Button";
import { FormError } from "@/features/shell/ui/Fields";
import { EmptyState, ErrorState, LoadingState } from "@/features/shell/ui/States";
import { CheckGlyph } from "@/features/shell/ui/Glyph";
import { useToast } from "@/features/shell/ui/Toast";
import { fetchComments, postComment, setThreadResolved, type CommentThread, type NewComment } from "./api";
import { workflowErrorMessage } from "./errors";

export const commentsKey = (datasetId: string) => ["workflow", "comments", datasetId] as const;

/** Text area with label; Ctrl or Cmd plus Enter sends (04-validation.md 5). */
export function CommentComposer({
  label,
  submitLabel,
  busy,
  error,
  onSubmit,
  autoFocus,
}: {
  label: string;
  submitLabel: string;
  busy?: boolean;
  error?: string | null;
  onSubmit: (body: string) => void;
  autoFocus?: boolean;
}) {
  const t = useTranslations("val.comment");
  const [value, setValue] = useState("");
  const fieldId = useId();
  const body = value.trim();

  function send() {
    if (!body || busy) return;
    onSubmit(body);
  }
  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      send();
    }
  }
  // The text is cleared by the parent through a key change after a successful send.
  return (
    <form
      className="val-composer"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      <label className="ui-label" htmlFor={fieldId}>
        {label}
      </label>
      <textarea
        id={fieldId}
        className="ui-input val-textarea"
        rows={3}
        value={value}
        autoFocus={autoFocus}
        placeholder={t("placeholder")}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={onKeyDown}
      />
      {error ? <FormError>{error}</FormError> : null}
      <div className="val-composer-actions">
        <span className="tiny">{t("shortcut")}</span>
        <Button type="submit" variant="primary" size="sm" disabled={!body || busy} aria-busy={busy}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}

function anchorLabel(t: (key: string, values?: Record<string, string>) => string, thread: CommentThread): string {
  const record = thread.submissionId ? thread.submissionId.slice(0, 4) : null;
  if (thread.level === "dataset" || !record) return t("level.dataset");
  if (thread.level === "field") return t("anchor.field", { record, field: thread.fieldName ?? "" });
  return t("anchor.record", { record });
}

function ThreadView({ datasetId, thread, canWrite, canResolve }: { datasetId: string; thread: CommentThread; canWrite: boolean; canResolve: boolean }) {
  const t = useTranslations("val.comment");
  const te = useTranslations("val.errors");
  const tr = useTranslations("adm.role");
  const format = useFormatter();
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const [replying, setReplying] = useState(false);
  const [composerKey, setComposerKey] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const reply = useMutation({
    mutationFn: (body: NewComment) => postComment(datasetId, body),
    onSuccess: async () => {
      setError(null);
      setReplying(false);
      setComposerKey((k) => k + 1);
      notify(t("toast.sent"));
      await queryClient.invalidateQueries({ queryKey: commentsKey(datasetId) });
    },
    onError: (e) => setError(workflowErrorMessage(te, e)),
  });
  const resolve = useMutation({
    mutationFn: (resolved: boolean) => setThreadResolved(thread.id, resolved),
    onSuccess: async (_d, resolved) => {
      notify(resolved ? t("toast.resolved") : t("toast.reopened"));
      await queryClient.invalidateQueries({ queryKey: commentsKey(datasetId) });
    },
    onError: (e) => notify(workflowErrorMessage(te, e), "error"),
  });

  const when = (iso: string) => format.dateTime(new Date(iso), { dateStyle: "medium", timeStyle: "short" });
  const roleText = (roles?: string[]) => (roles ?? []).map((r) => (isRole(r) ? tr(ROLE_LABEL_KEY[r]) : r)).join(", ");
  const headingId = `thread-${thread.id}`;

  return (
    <article className="val-thread" data-resolved={thread.resolved} aria-labelledby={headingId}>
      <header>
        <span id={headingId} className="ui-tag" data-tone="info">
          {anchorLabel(t, thread)}
        </span>
        {thread.resolved ? (
          <span className="ui-tag" data-tone="success">
            <CheckGlyph size={12} />
            {t("resolvedBy", { name: thread.resolvedBy?.name ?? "" })}
          </span>
        ) : null}
      </header>
      <ol className="val-messages">
        {[
          { id: thread.id, author: thread.author, createdAt: thread.createdAt, body: thread.body },
          ...thread.replies,
        ].map((m) => (
          <li key={m.id} className="val-comment">
            <span className={`val-av${(m.author.roles ?? []).includes("hq_reviewer") ? " hq" : ""}`} aria-hidden="true">
              {m.author.name.trim().slice(0, 2).toUpperCase()}
            </span>
            <div>
              <p className="small val-meta">
                <strong>{m.author.name}</strong> · {roleText(m.author.roles)} · <time dateTime={m.createdAt}>{when(m.createdAt)}</time>
              </p>
              <p className="val-body">{m.body}</p>
            </div>
          </li>
        ))}
      </ol>
      <div className="val-thread-actions">
        {canWrite && !thread.resolved ? (
          <Button size="sm" aria-expanded={replying} onClick={() => setReplying((v) => !v)}>
            {t("reply")}
          </Button>
        ) : null}
        {canResolve ? (
          <Button size="sm" disabled={resolve.isPending} onClick={() => resolve.mutate(!thread.resolved)}>
            {thread.resolved ? t("reopen") : t("resolve")}
          </Button>
        ) : null}
      </div>
      {replying ? (
        <CommentComposer
          key={composerKey}
          label={t("replyLabel", { anchor: anchorLabel(t, thread) })}
          submitLabel={t("send")}
          busy={reply.isPending}
          error={error}
          autoFocus
          onSubmit={(body) => reply.mutate({ body, parentId: thread.id })}
        />
      ) : null}
    </article>
  );
}

/** Threads of a dataset at the three levels (R-VW-2), plus the composer for a batch-level comment. */
export function CommentsPanel({ datasetId, projectId }: { datasetId: string; projectId: string }) {
  const t = useTranslations("val.comment");
  const te = useTranslations("val.errors");
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const canWrite = useProjectCan("comment:write", projectId);
  const canResolve = useProjectCan("comment:resolve", projectId);
  const [composerKey, setComposerKey] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const threads = useQuery({
    queryKey: commentsKey(datasetId),
    queryFn: ({ signal }) => fetchComments(datasetId, signal),
    refetchInterval: 30_000,
  });
  const create = useMutation({
    mutationFn: (body: NewComment) => postComment(datasetId, body),
    onSuccess: async () => {
      setError(null);
      setComposerKey((k) => k + 1);
      notify(t("toast.sent"));
      await queryClient.invalidateQueries({ queryKey: commentsKey(datasetId) });
    },
    onError: (e) => setError(workflowErrorMessage(te, e)),
  });

  const items = threads.data?.items ?? [];
  const open = items.filter((x) => !x.resolved);
  const resolved = items.filter((x) => x.resolved);

  return (
    <div>
      {threads.isPending ? (
        <LoadingState rows={3} />
      ) : threads.isError ? (
        <ErrorState message={te("comments")} onRetry={() => threads.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState>{t("none")}</EmptyState>
      ) : (
        <div aria-live="polite">
          {open.map((th) => (
            <ThreadView key={th.id} datasetId={datasetId} thread={th} canWrite={canWrite} canResolve={canResolve} />
          ))}
          {resolved.length > 0 ? (
            <details className="val-resolved">
              <summary>{t("resolvedCount", { count: resolved.length })}</summary>
              {resolved.map((th) => (
                <ThreadView key={th.id} datasetId={datasetId} thread={th} canWrite={canWrite} canResolve={canResolve} />
              ))}
            </details>
          ) : null}
        </div>
      )}
      {canWrite ? (
        <CommentComposer
          key={composerKey}
          label={t("aria")}
          submitLabel={t("send")}
          busy={create.isPending}
          error={error}
          onSubmit={(body) => create.mutate({ body, level: "dataset" })}
        />
      ) : (
        <p className="small">{t("readOnly")}</p>
      )}
    </div>
  );
}
