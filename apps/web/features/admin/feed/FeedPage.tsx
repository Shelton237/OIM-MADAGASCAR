"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FEED_COLLECTIONS, FEED_LEVELS, type FeedCollection, type FeedLevel } from "@mdp/shared";
import { useCan } from "@/features/shell/auth/SessionProvider";
import { useProjectContext } from "@/features/shell/context/ProjectContext";
import { Button } from "@/features/shell/ui/Button";
import { ConfirmDialog } from "@/features/shell/ui/ConfirmDialog";
import { CheckField, FormError, TextField } from "@/features/shell/ui/Fields";
import { EmptyState, ErrorState, LoadingState } from "@/features/shell/ui/States";
import { Banner, StatusTag, type Tone } from "@/features/shell/ui/Tags";
import { useToast } from "@/features/shell/ui/Toast";
import { useDateTime } from "../common";
import { adminErrorMessage } from "../errors";
import { CopyButton } from "../kobo/CopyButton";
import "./feed.css";
import { createFeedToken, feedServiceUrl, fetchFeedAccesses, fetchFeedTokens, revokeFeedToken, type FeedToken } from "./api";

const STATUS_TONE: Record<FeedToken["status"], Tone> = { active: "success", expired: "neutral", revoked: "danger" };

function Accesses({ token }: { token: FeedToken }) {
  const t = useTranslations("adm.feed");
  const te = useTranslations("adm.errors");
  const dt = useDateTime();
  const accesses = useQuery({ queryKey: ["admin", "feed", "accesses", token.id], queryFn: ({ signal }) => fetchFeedAccesses(token.id, signal) });
  if (accesses.isPending) return <LoadingState rows={2} />;
  if (accesses.isError) return <ErrorState message={adminErrorMessage(te, accesses.error)} onRetry={() => accesses.refetch()} />;
  if (accesses.data.items.length === 0) return <p className="small">{t("noAccess")}</p>;
  return (
    <div className="ui-tablewrap">
      <table className="ui-table">
        <caption className="sr-only">{t("accesses", { label: token.label })}</caption>
        <thead>
          <tr>
            <th scope="col">{t("col.when")}</th>
            <th scope="col">{t("col.collection")}</th>
            <th scope="col" className="hide-narrow">
              {t("col.period")}
            </th>
            <th scope="col">{t("col.rows")}</th>
            <th scope="col">{t("col.status")}</th>
          </tr>
        </thead>
        <tbody>
          {accesses.data.items.map((a, i) => (
            <tr key={i}>
              <td>{dt(a.accessedAt)}</td>
              <td>
                {a.collection} <span className="tiny">({a.format})</span>
              </td>
              <td className="hide-narrow">{a.period ? `${a.period.from ?? "…"} → ${a.period.to ?? "…"}` : "-"}</td>
              <td>{a.rowCount}</td>
              <td>{a.status < 400 ? t("served", { status: a.status }) : t("refusedStatus", { status: a.status })}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function TokenCard({ token }: { token: FeedToken }) {
  const t = useTranslations("adm.feed");
  const te = useTranslations("adm.errors");
  const dt = useDateTime();
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const [confirm, setConfirm] = useState(false);
  const [showLog, setShowLog] = useState(false);
  const revoke = useMutation({
    mutationFn: () => revokeFeedToken(token.id),
    onSuccess: async () => {
      setConfirm(false);
      notify(te("savedLogged"));
      await queryClient.invalidateQueries({ queryKey: ["admin", "feed", "tokens", token.projectId] });
    },
    onError: (e) => notify(adminErrorMessage(te, e), "error"),
  });
  const collections = token.scope.collections.length ? token.scope.collections.join(", ") : t("allCollections");
  const levels = token.scope.levels.length ? token.scope.levels.map((l) => t(`level.${l}`)).join(", ") : t("allLevels");
  return (
    <section className="ui-card" aria-labelledby={`feed-${token.id}`}>
      <div className="adm-section-head">
        <h2 id={`feed-${token.id}`}>{token.label}</h2>
        <StatusTag tone={STATUS_TONE[token.status]}>{t(`status.${token.status}`)}</StatusTag>
      </div>
      <dl className="adm-kv">
        <dt>{t("hint")}</dt>
        <dd>
          <code>{token.tokenHint}…</code>
        </dd>
        <dt>{t("scope")}</dt>
        <dd>
          {collections} · {levels}
          {token.scope.allowUrlKey ? ` · ${t("urlKeyOn")}` : ""}
        </dd>
        <dt>{t("expires")}</dt>
        <dd>{token.expiresAt ? dt(token.expiresAt) : t("noExpiry")}</dd>
        <dt>{t("lastAccess")}</dt>
        <dd>{token.lastAccessAt ? dt(token.lastAccessAt) : t("never")}</dd>
        <dt>{t("volume")}</dt>
        <dd>{t("volumeValue", { requests: token.requestCount, rows: token.rowCount })}</dd>
      </dl>
      <div className="rep-toolbar">
        <Button size="sm" aria-expanded={showLog} aria-controls={`feed-log-${token.id}`} onClick={() => setShowLog((v) => !v)}>
          {showLog ? t("hideLog") : t("showLog")}
        </Button>
        {token.status === "active" ? (
          <Button size="sm" variant="danger" aria-label={t("revokeLabel", { label: token.label })} onClick={() => setConfirm(true)}>
            {t("revoke")}
          </Button>
        ) : null}
      </div>
      {showLog ? (
        <div id={`feed-log-${token.id}`}>
          <Accesses token={token} />
        </div>
      ) : null}
      {confirm ? (
        <ConfirmDialog title={t("revokeTitle")} confirmLabel={t("revoke")} danger busy={revoke.isPending} onCancel={() => setConfirm(false)} onConfirm={() => revoke.mutate()}>
          {t("revokeConfirm", { label: token.label })}
        </ConfirmDialog>
      ) : null}
    </section>
  );
}

function CreateForm({ projectId }: { projectId: string }) {
  const t = useTranslations("adm.feed");
  const te = useTranslations("adm.errors");
  const queryClient = useQueryClient();
  const [label, setLabel] = useState("");
  const [expires, setExpires] = useState("");
  const [collections, setCollections] = useState<FeedCollection[]>([]);
  const [levels, setLevels] = useState<FeedLevel[]>([]);
  const [allowUrlKey, setAllowUrlKey] = useState(false);
  const [issued, setIssued] = useState<{ token: string; label: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: () =>
      createFeedToken({
        projectId,
        label: label.trim(),
        scope: { collections, levels, allowUrlKey },
        expiresAt: expires ? new Date(`${expires}T23:59:59Z`).toISOString() : null,
      }),
    onSuccess: async (res) => {
      setIssued({ token: res.token, label: res.label });
      setLabel("");
      setExpires("");
      setCollections([]);
      setLevels([]);
      setAllowUrlKey(false);
      setError(null);
      await queryClient.invalidateQueries({ queryKey: ["admin", "feed", "tokens", projectId] });
    },
    onError: (e) => setError(adminErrorMessage(te, e)),
  });

  const toggle = <T extends string>(list: T[], value: T, set: (next: T[]) => void) => set(list.includes(value) ? list.filter((x) => x !== value) : [...list, value]);

  return (
    <section className="ui-card" aria-labelledby="feed-create">
      <h2 id="feed-create">{t("create")}</h2>
      {issued ? (
        <Banner tone="success">
          <p>{t("issued", { label: issued.label })}</p>
          <p>
            <code className="feed-token">{issued.token}</code> <CopyButton value={issued.token} label={t("copyToken")} />
          </p>
          <p className="small">{t("issuedOnce")}</p>
        </Banner>
      ) : null}
      <div className="adm-inline-form">
        <TextField label={t("label")} value={label} maxLength={200} onChange={(e) => setLabel(e.target.value)} help={t("labelHelp")} />
        <TextField label={t("expiresField")} type="date" value={expires} onChange={(e) => setExpires(e.target.value)} help={t("expiresHelp")} />
      </div>
      <fieldset className="feed-fieldset">
        <legend>{t("collectionsField")}</legend>
        <p className="small">{t("emptyMeansAll")}</p>
        {FEED_COLLECTIONS.map((c) => (
          <CheckField key={c} label={c} checked={collections.includes(c)} onChange={() => toggle(collections, c, setCollections)} />
        ))}
      </fieldset>
      <fieldset className="feed-fieldset">
        <legend>{t("levelsField")}</legend>
        <p className="small">{t("emptyMeansAll")}</p>
        {FEED_LEVELS.map((l) => (
          <CheckField key={l} label={t(`level.${l}`)} checked={levels.includes(l)} onChange={() => toggle(levels, l, setLevels)} />
        ))}
      </fieldset>
      <CheckField label={t("allowUrlKey")} checked={allowUrlKey} onChange={(e) => setAllowUrlKey(e.target.checked)} />
      <p className="small">{t("allowUrlKeyHelp")}</p>
      {error ? <FormError>{error}</FormError> : null}
      <div className="rep-toolbar">
        <Button variant="primary" disabled={!label.trim() || create.isPending} onClick={() => create.mutate()}>
          {t("createAction")}
        </Button>
      </div>
    </section>
  );
}

/** Administration › Integrations › Validated data feed: partner tokens, scope, expiry, revocation, access journal (ADR-0029). */
export function FeedPage() {
  const t = useTranslations("adm.feed");
  const te = useTranslations("adm.errors");
  const { project, projectId } = useProjectContext();
  const allowed = useCan("project:update", project ? { id: project.id, countryId: project.countryId } : null);
  const tokens = useQuery({ queryKey: ["admin", "feed", "tokens", projectId], queryFn: ({ signal }) => fetchFeedTokens(projectId as string, signal), enabled: allowed && Boolean(projectId) });

  if (!projectId || !project) return <EmptyState>{t("needProject")}</EmptyState>;
  if (!allowed) return <ErrorState message={te("forbidden")} />;
  const url = feedServiceUrl(project.code);
  return (
    <section aria-labelledby="feed-title" className="adm-grid">
      <h1 id="feed-title">{t("title")}</h1>
      <p className="small">{t("note")}</p>
      <section className="ui-card" aria-labelledby="feed-url-title">
        <h2 id="feed-url-title">{t("urlTitle")}</h2>
        <p>
          <code className="feed-token">{url}</code> <CopyButton value={url} label={t("copyUrl")} />
        </p>
        <p className="small">{t("urlHelp")}</p>
      </section>
      <CreateForm projectId={projectId} />
      {tokens.isPending ? (
        <LoadingState />
      ) : tokens.isError ? (
        <ErrorState message={adminErrorMessage(te, tokens.error)} onRetry={() => tokens.refetch()} />
      ) : tokens.data.items.length === 0 ? (
        <EmptyState>{t("none")}</EmptyState>
      ) : (
        tokens.data.items.map((x) => <TokenCard key={x.id} token={x} />)
      )}
    </section>
  );
}
