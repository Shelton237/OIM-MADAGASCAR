"use client";

import { LogSourceLabel } from "./LogSourceLabel";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCan } from "@/features/shell/auth/SessionProvider";
import { Button } from "@/features/shell/ui/Button";
import { ConfirmDialog } from "@/features/shell/ui/ConfirmDialog";
import { Dialog } from "@/features/shell/ui/Dialog";
import { CheckField, FormError, TextField } from "@/features/shell/ui/Fields";
import { EmptyState, ErrorState, LoadingState } from "@/features/shell/ui/States";
import { Banner, StatusTag } from "@/features/shell/ui/Tags";
import { useToast } from "@/features/shell/ui/Toast";
import { useDateTime } from "../common";
import { adminErrorMessage } from "../errors";
import { originOfUrl, outboundErrorMessage } from "../privacy/outbound";
import {
  canTestConnector,
  CONNECTOR_TONE,
  connectorStatus,
  fetchConnector,
  fetchRuns,
  rotateWebhookSecret,
  runCatchUp,
  testConnector,
  updateConnector,
  WEBHOOK_HEADER,
  webhookEndpoint,
  type ConnectorState,
  type ConnectorUpdate,
} from "./api";
import { CopyButton } from "./CopyButton";
import "./kobo.css";

const PAGE = 25;

function ConnectorDialog({ state, onClose }: { state: ConnectorState; onClose: () => void }) {
  const t = useTranslations("adm.kobo");
  const te = useTranslations("adm.errors");
  const tc = useTranslations("common");
  const to = useTranslations("privacy.outbound");
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const [baseUrl, setBaseUrl] = useState(state.baseUrl ?? "");
  const [token, setToken] = useState("");
  const [interval, setIntervalMin] = useState(String(state.catchUpIntervalMin));
  const [failures, setFailures] = useState(String(state.alertAfterFailures));
  const [recipients, setRecipients] = useState(state.alertRecipients.join(", "));
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: (body: ConnectorUpdate) => updateConnector(body),
    onSuccess: async (_view, body) => {
      // A new URL or token resets the status to "to test": say what the next step is.
      notify(body.token !== undefined || body.baseUrl !== undefined ? t("savedThenTest") : te("savedLogged"));
      await queryClient.invalidateQueries({ queryKey: ["admin", "kobo"] });
      onClose();
    },
    onError: (e) => setError(outboundErrorMessage(to, e, "token") ?? adminErrorMessage(te, e)),
  });

  const urlInvalid = baseUrl !== "" && !/^https?:\/\/\S+$/i.test(baseUrl);
  // The saved token is bound to the server origin (scheme, host, port): moving to another origin needs a new token.
  const storedOrigin = originOfUrl(state.baseUrl);
  const tokenRequired = Boolean(state.tokenLast4) && storedOrigin !== null && baseUrl !== (state.baseUrl ?? "") && originOfUrl(baseUrl) !== storedOrigin && token === "";
  const dirty = baseUrl !== (state.baseUrl ?? "") || token !== "" || interval !== String(state.catchUpIntervalMin) || failures !== String(state.alertAfterFailures) || recipients !== state.alertRecipients.join(", ");

  function submit() {
    const body: ConnectorUpdate = {};
    if (baseUrl !== (state.baseUrl ?? "")) body.baseUrl = baseUrl;
    if (token) body.token = token;
    if (interval !== String(state.catchUpIntervalMin)) body.catchUpIntervalMin = Number(interval);
    if (failures !== String(state.alertAfterFailures)) body.alertAfterFailures = Number(failures);
    if (recipients !== state.alertRecipients.join(", ")) body.alertRecipients = recipients.split(",").map((r) => r.trim()).filter(Boolean);
    save.mutate(body);
  }

  return (
    <Dialog title={t("edit")} onClose={onClose} hideClose>
      {error ? <FormError>{error}</FormError> : null}
      <TextField label={t("server")} type="url" value={baseUrl} error={urlInvalid ? t("urlInvalid") : null} help={t("serverHelp")} onChange={(e) => setBaseUrl(e.target.value)} />
      <TextField
        label={t("token")}
        type="password"
        autoComplete="off"
        value={token}
        placeholder={state.tokenLast4 ? t("tokenSaved", { last4: state.tokenLast4 }) : ""}
        help={t("tokenHelp")}
        error={tokenRequired ? to("tokenRequired") : null}
        required={tokenRequired}
        onChange={(e) => setToken(e.target.value)}
      />
      <TextField label={t("catchUpField")} type="number" min={1} max={1440} value={interval} onChange={(e) => setIntervalMin(e.target.value)} />
      <TextField label={t("failuresField")} type="number" min={1} max={100} value={failures} onChange={(e) => setFailures(e.target.value)} />
      <TextField label={t("recipients")} help={t("recipientsHelp")} value={recipients} onChange={(e) => setRecipients(e.target.value)} />
      <div className="ui-dialog-actions">
        <Button onClick={onClose} disabled={save.isPending}>
          {tc("cancel")}
        </Button>
        <Button variant="primary" disabled={!dirty || urlInvalid || tokenRequired || save.isPending} onClick={submit}>
          {tc("save")}
        </Button>
      </div>
    </Dialog>
  );
}

/** REST Service settings to paste in KoBo; the secret value appears only in the one-time dialog. */
function RestServiceSettings({ state, secret }: { state: ConnectorState; secret?: string }) {
  const t = useTranslations("adm.kobo.webhook");
  const endpoint = webhookEndpoint(state, t("assetPlaceholder"));
  return (
    <dl className="kobo-settings">
      <dt>{t("endpoint")}</dt>
      <dd>
        <code>{endpoint}</code>
        <CopyButton value={endpoint} label={t("copyEndpoint")} />
      </dd>
      <dt>{t("format")}</dt>
      <dd>{t("formatValue")}</dd>
      <dt>{t("headerName")}</dt>
      <dd>
        <code>{WEBHOOK_HEADER}</code>
        <CopyButton value={WEBHOOK_HEADER} label={t("copyHeaderName")} />
      </dd>
      <dt>{t("headerValue")}</dt>
      <dd>
        {secret ? (
          <>
            <code className="ui-secret" data-testid="webhook-secret">
              {secret}
            </code>
            <CopyButton value={secret} label={t("copySecret")} />
          </>
        ) : (
          <span className="small">{t("headerValueHidden")}</span>
        )}
      </dd>
    </dl>
  );
}

/** Shows a freshly generated webhook secret once. It lives only in this component's props, never in the query cache. */
function WebhookSecretDialog({ state, secret, onClose }: { state: ConnectorState; secret: string; onClose: () => void }) {
  const t = useTranslations("adm.kobo.webhook");
  return (
    <Dialog title={t("generatedTitle")} onClose={onClose} hideClose persistent>
      <Banner tone="warning">{t("onceWarning")}</Banner>
      <p className="small">{t("pasteIntro")}</p>
      <RestServiceSettings state={state} secret={secret} />
      <p className="small">{t("endpointHelp")}</p>
      <div className="ui-dialog-actions">
        <Button variant="primary" data-autofocus onClick={onClose}>
          {t("done")}
        </Button>
      </div>
    </Dialog>
  );
}

/** Real-time notifications (R-KB-3): shared secret and the REST Service settings to configure in KoBo. */
function WebhookCard({ state }: { state: ConnectorState }) {
  const t = useTranslations("adm.kobo.webhook");
  const te = useTranslations("adm.errors");
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const source = state.webhookSecretSource ?? (state.webhookSecretSet ? "database" : "none");

  const rotate = useMutation({
    mutationFn: rotateWebhookSecret,
    onSuccess: async (r) => {
      setConfirming(false);
      setError(null);
      setSecret(r.secret);
      await queryClient.invalidateQueries({ queryKey: ["admin", "kobo", "connector"] });
    },
    onError: (e) => setError(adminErrorMessage(te, e)),
  });

  return (
    <section className="ui-card" aria-labelledby="kobo-webhook-title">
      <div className="adm-section-head">
        <h2 id="kobo-webhook-title">{t("title")}</h2>
        <Button onClick={() => (source === "database" ? setConfirming(true) : rotate.mutate())} disabled={rotate.isPending}>
          {source === "database" ? t("rotate") : t("generate")}
        </Button>
      </div>
      <p className="small">{t("intro")}</p>
      {!confirming && error ? <FormError>{error}</FormError> : null}
      <dl className="adm-kv">
        <dt>{t("secretLabel")}</dt>
        <dd>
          {source === "database" ? (
            <StatusTag tone="success">{t("secretDatabase", { last4: state.webhookSecretLast4 ?? "-" })}</StatusTag>
          ) : source === "environment" ? (
            <StatusTag tone="warning">{t("secretEnvironment")}</StatusTag>
          ) : (
            <StatusTag tone="neutral">{t("secretNone")}</StatusTag>
          )}
        </dd>
        <dt>{t("receiving")}</dt>
        <dd>
          <StatusTag tone={state.restServiceActive ? "success" : "warning"}>{state.restServiceActive ? t("active") : t("inactive")}</StatusTag>
        </dd>
      </dl>
      <details>
        <summary>{t("settingsTitle")}</summary>
        <RestServiceSettings state={state} />
        <p className="small">{t("endpointHelp")}</p>
        <p className="small">{t("precedence")}</p>
      </details>
      {confirming ? (
        <ConfirmDialog
          title={t("rotateTitle")}
          confirmLabel={t("rotateConfirm")}
          onConfirm={() => rotate.mutate()}
          onCancel={() => {
            setConfirming(false);
            setError(null);
          }}
          busy={rotate.isPending}
          error={error}
          danger
        >
          <p>{t("rotateBody")}</p>
        </ConfirmDialog>
      ) : null}
      {secret ? <WebhookSecretDialog state={state} secret={secret} onClose={() => setSecret(null)} /> : null}
    </section>
  );
}

/** KoBo connector status and settings, real-time notifications and the ingestion log (R-KB-1, R-KB-3, R-KB-6, R-KB-8). */
export function KoboPage() {
  const t = useTranslations("adm.kobo");
  const te = useTranslations("adm.errors");
  const tc = useTranslations("common");
  const dt = useDateTime();
  const { notify } = useToast();
  const queryClient = useQueryClient();
  const allowed = useCan("connector:manage");
  const [editing, setEditing] = useState(false);
  const [failuresOnly, setFailuresOnly] = useState(false);
  const [offset, setOffset] = useState(0);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  const connector = useQuery({ queryKey: ["admin", "kobo", "connector"], queryFn: ({ signal }) => fetchConnector(signal), enabled: allowed });
  const runs = useQuery({
    queryKey: ["admin", "kobo", "runs", failuresOnly, offset],
    queryFn: ({ signal }) => fetchRuns(failuresOnly, PAGE, offset, signal),
    placeholderData: keepPreviousData,
    enabled: allowed,
  });
  const test = useMutation({
    mutationFn: testConnector,
    onSuccess: async (r) => {
      setTestResult({
        ok: r.ok,
        text: r.ok ? t("testOk") : r.status === "unauthorized" ? t("testRefused") : t("testFailed", { reason: r.message ?? r.code ?? "-" }),
      });
      // The outcome is stored server-side as the connector status.
      await queryClient.invalidateQueries({ queryKey: ["admin", "kobo", "connector"] });
    },
    onError: (e) => setTestResult({ ok: false, text: adminErrorMessage(te, e) }),
  });
  const catchUp = useMutation({
    mutationFn: () => runCatchUp("incremental"),
    onSuccess: async () => {
      notify(t("catchUpQueued"));
      await queryClient.invalidateQueries({ queryKey: ["admin", "kobo", "runs"] });
    },
    onError: (e) => notify(adminErrorMessage(te, e), "error"),
  });

  if (!allowed) return <ErrorState message={te("forbidden")} />;
  const c = connector.data;
  const status = c ? connectorStatus(c) : null;
  const testable = !!c && canTestConnector(c);

  return (
    <section aria-labelledby="kobo-title" className="adm-grid">
      <div className="adm-section-head">
        <h1 id="kobo-title">{t("title")}</h1>
        <div className="rep-toolbar">
          <Button
            variant={status === "untested" ? "primary" : "secondary"}
            onClick={() => test.mutate()}
            disabled={test.isPending || !testable}
            aria-busy={test.isPending}
            title={c && !testable ? t("testNeedsConfig") : undefined}
          >
            {t("test")}
          </Button>
          <Button variant={status === "untested" ? "secondary" : "primary"} onClick={() => setEditing(true)} disabled={!c}>
            {status === "unconfigured" ? t("configure") : t("edit")}
          </Button>
        </div>
      </div>
      <p role="status" className="small">
        {testResult ? <StatusTag tone={testResult.ok ? "success" : "danger"}>{testResult.text}</StatusTag> : null}
      </p>

      {connector.isPending ? (
        <LoadingState rows={4} />
      ) : connector.isError || !c || !status ? (
        <ErrorState message={adminErrorMessage(te, connector.error)} onRetry={() => connector.refetch()} />
      ) : (
        <>
          <div className="ui-card">
            <p className="small">{t(`statusHint.${status}`)}</p>
            <dl className="adm-kv">
              <dt>{t("statusLabel")}</dt>
              <dd>
                <StatusTag tone={CONNECTOR_TONE[status]}>{t(`status.${status}`)}</StatusTag>
                {c.lastCheckedAt ? <span className="tiny"> {t("lastChecked", { when: dt(c.lastCheckedAt) })}</span> : null}
              </dd>
              <dt>{t("server")}</dt>
              <dd>{c.baseUrl ?? "-"}</dd>
              <dt>{t("token")}</dt>
              <dd>{c.tokenLast4 ? t("tokenSaved", { last4: c.tokenLast4 }) : t("tokenNone")}</dd>
              <dt>{t("realtime")}</dt>
              <dd>
                <StatusTag tone={c.restServiceActive ? "success" : "warning"}>{c.restServiceActive ? t("realtimeOn") : t("realtimeOff")}</StatusTag>{" "}
                <span className="small">{t("lastSubmission", { when: dt(c.lastSubmissionAt) })}</span>
              </dd>
              <dt>{t("catchUp")}</dt>
              <dd>
                {t("catchUpValue", { minutes: c.catchUpIntervalMin })}
                {c.lastCatchupAt ? <span className="tiny"> {t("lastCatchUp", { when: dt(c.lastCatchupAt) })}</span> : null}
              </dd>
              <dt>{t("failureAlert")}</dt>
              <dd>{t("failureValue", { count: c.alertAfterFailures, current: c.failureCount })}</dd>
            </dl>
            {c.lastError && (status === "error" || status === "unauthorized") ? <FormError>{t("lastError", { error: c.lastError })}</FormError> : null}
            <details>
              <summary>{t("technical")}</summary>
              <p className="small">
                <code>GET {c.baseUrl ?? "…"}/api/v2/assets/{"{uid}"}/data/</code>
              </p>
            </details>
          </div>
          <WebhookCard state={c} />
        </>
      )}

      <div className="adm-section-head">
        <h2>{t("runs")}</h2>
        <div className="rep-toolbar">
          <CheckField
            label={t("failuresOnly")}
            checked={failuresOnly}
            onChange={(e) => {
              setFailuresOnly(e.target.checked);
              setOffset(0);
            }}
          />
          <Button onClick={() => catchUp.mutate()} disabled={catchUp.isPending}>
            {t("retry")}
          </Button>
        </div>
      </div>
      {runs.isPending ? (
        <LoadingState />
      ) : runs.isError ? (
        <ErrorState message={adminErrorMessage(te, runs.error)} onRetry={() => runs.refetch()} />
      ) : runs.data.items.length === 0 ? (
        <EmptyState>{t("runsEmpty")}</EmptyState>
      ) : (
        <>
          <div className="ui-tablewrap">
            <table className="ui-table">
              <caption className="sr-only">{t("runs")}</caption>
              <thead>
                <tr>
                  <th scope="col">{t("col.when")}</th>
                  <th scope="col">{t("col.form")}</th>
                  <th scope="col">{t("col.source")}</th>
                  <th scope="col">{t("col.result")}</th>
                  <th scope="col" className="hide-narrow">
                    {t("col.error")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {runs.data.items.map((r) => (
                  <tr key={r.id}>
                    <td>{dt(r.at)}</td>
                    <td>{r.form ?? "-"}</td>
                    <td>
                      <LogSourceLabel source={r.source} />
                    </td>
                    <td>
                      <StatusTag tone={r.result === "failure" ? "danger" : r.result === "success" ? "success" : r.result === "quarantined" || r.result === "alert" ? "warning" : "neutral"}>
                        {t(`result.${r.result}`)}
                      </StatusTag>
                    </td>
                    <td className="hide-narrow">
                      {r.error ?? "-"}
                      {r.errorCode ? <code className="tiny"> {r.errorCode}</code> : null}
                      {r.retryCount ? <span className="tiny"> {t("retries", { count: r.retryCount })}</span> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <nav className="adm-pager" aria-label={t("pagination")}>
            <span className="small">{`${offset + 1}–${offset + runs.data.items.length} / ${runs.data.total}`}</span>
            <Button size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>
              {tc("previous")}
            </Button>
            <Button size="sm" disabled={offset + runs.data.items.length >= runs.data.total} onClick={() => setOffset(offset + PAGE)}>
              {tc("next")}
            </Button>
          </nav>
        </>
      )}
      {editing && c ? <ConnectorDialog state={c} onClose={() => setEditing(false)} /> : null}
    </section>
  );
}
