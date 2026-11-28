"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCan } from "@/features/shell/auth/SessionProvider";
import { ApiError } from "@/features/shell/lib/api";
import { Button } from "@/features/shell/ui/Button";
import { ConfirmDialog } from "@/features/shell/ui/ConfirmDialog";
import { FormError } from "@/features/shell/ui/Fields";
import { StatusTag } from "@/features/shell/ui/Tags";
import { useToast } from "@/features/shell/ui/Toast";
import { useDateTime } from "../common";
import { adminErrorMessage } from "../errors";
import { catchUpForm, fetchConnector, reprocessForm, syncFormSchema, webhookEndpoint, type FormRecord } from "./api";
import { CopyButton } from "./CopyButton";
import { FieldMapping } from "./FieldMapping";

const KOBO_CODES = ["unauthorized", "forbidden", "not_found", "rate_limited", "server_error", "network"];

type Pending = "reprocess" | "fullCatchUp" | null;

/** Per-form console: status, schema synchronisation, reprocessing, full catch-up, REST Service URL and, unless shown in its own tab, field mapping. */
export function FormPanel({ form, withMapping = true }: { form: FormRecord; withMapping?: boolean }) {
  const t = useTranslations("adm.forms.panel");
  const te = useTranslations("adm.errors");
  const dt = useDateTime();
  const { notify } = useToast();
  const queryClient = useQueryClient();
  const isConnectorAdmin = useCan("connector:manage");
  const [confirm, setConfirm] = useState<Pending>(null);
  const [error, setError] = useState<string | null>(null);
  // The receiver URL comes from the connector view (APP_BASE_URL); administrators only, others use the browser origin.
  const connector = useQuery({ queryKey: ["admin", "kobo", "connector"], queryFn: ({ signal }) => fetchConnector(signal), enabled: isConnectorAdmin });
  const endpoint = webhookEndpoint({ webhookUrl: connector.data?.webhookUrl ?? null }, form.assetUid);

  function explain(e: unknown): string {
    if (e instanceof ApiError && e.code === "kobo_error") {
      const code = (e.details as { koboCode?: unknown } | undefined)?.koboCode;
      return t(`koboError.${typeof code === "string" && KOBO_CODES.includes(code) ? code : "other"}`);
    }
    if (e instanceof ApiError && e.code === "conflict") return t("notConfigured");
    return adminErrorMessage(te, e);
  }

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["admin", "forms"] });

  const sync = useMutation({
    mutationFn: () => syncFormSchema(form.id),
    onSuccess: async (r) => {
      setError(null);
      notify(r.created ? t("syncedNew", { version: r.versionNumber }) : t("syncedSame", { version: r.versionNumber }));
      await refresh();
    },
    onError: (e) => setError(explain(e)),
  });
  const reprocess = useMutation({
    mutationFn: () => reprocessForm(form.id),
    onSuccess: async () => {
      setConfirm(null);
      setError(null);
      notify(t("reprocessQueued"));
      await queryClient.invalidateQueries({ queryKey: ["admin", "kobo", "runs"] });
    },
    onError: (e) => setError(explain(e)),
  });
  const fullCatchUp = useMutation({
    mutationFn: () => catchUpForm(form.id, "full"),
    onSuccess: async () => {
      setConfirm(null);
      setError(null);
      notify(t("catchUpQueued"));
      await queryClient.invalidateQueries({ queryKey: ["admin", "kobo", "runs"] });
    },
    onError: (e) => setError(explain(e)),
  });
  const busy = sync.isPending || reprocess.isPending || fullCatchUp.isPending;

  return (
    <div className="kobo-panel">
      <section aria-labelledby={`form-${form.id}-actions`}>
        <h3 id={`form-${form.id}-actions`}>{t("actions")}</h3>
        <dl className="adm-kv">
          <dt>{t("koboStatus")}</dt>
          <dd>
            {form.offline ? <StatusTag tone="info">{t("offline")}</StatusTag> : (form.koboStatus ?? "-")}
            {form.offline && form.xlsformIdString ? <span className="small">{t("offlineHelp", { idString: form.xlsformIdString })}</span> : null}
          </dd>
          <dt>{t("lastSubmission")}</dt>
          <dd>{dt(form.lastSubmissionAt)}</dd>
          <dt>{t("lastCatchUp")}</dt>
          <dd>{dt(form.lastCatchupAt)}</dd>
          <dt>{t("failures")}</dt>
          <dd>
            {form.consecutiveFailures ? <StatusTag tone="danger">{t("failureCount", { count: form.consecutiveFailures })}</StatusTag> : <StatusTag tone="success">{t("noFailure")}</StatusTag>}
            {form.lastError ? <span className="small"> {form.lastError}</span> : null}
          </dd>
        </dl>
        {!confirm && error ? <FormError>{error}</FormError> : null}
        <div className="kobo-actions">
          <Button onClick={() => sync.mutate()} disabled={busy} aria-busy={sync.isPending}>
            {t("sync")}
          </Button>
          <Button onClick={() => setConfirm("reprocess")} disabled={busy}>
            {t("reprocess")}
          </Button>
          <Button onClick={() => setConfirm("fullCatchUp")} disabled={busy}>
            {t("fullCatchUp")}
          </Button>
        </div>
        <p className="small">{t("actionsHelp")}</p>
      </section>

      <section aria-labelledby={`form-${form.id}-rest`}>
        <h3 id={`form-${form.id}-rest`}>{t("restService")}</h3>
        {form.offline ? (
          <p className="small">{t("restServiceOffline")}</p>
        ) : (
          <>
            <p className="small">{t("restServiceHelp")}</p>
            <p className="kobo-copy">
              <code>{endpoint}</code>
              <CopyButton value={endpoint} label={t("copyEndpoint", { form: form.name })} />
            </p>
          </>
        )}
      </section>

      {withMapping ? (
        <section aria-labelledby={`form-${form.id}-mapping`}>
          <h3 id={`form-${form.id}-mapping`}>{t("mapping")}</h3>
          <FieldMapping key={form.id} form={form} />
        </section>
      ) : null}

      {confirm ? (
        <ConfirmDialog
          title={confirm === "reprocess" ? t("reprocessTitle") : t("fullCatchUpTitle")}
          confirmLabel={confirm === "reprocess" ? t("reprocessConfirm") : t("fullCatchUpConfirm")}
          onConfirm={() => (confirm === "reprocess" ? reprocess.mutate() : fullCatchUp.mutate())}
          onCancel={() => {
            setConfirm(null);
            setError(null);
          }}
          busy={reprocess.isPending || fullCatchUp.isPending}
          error={error}
        >
          <p>{confirm === "reprocess" ? t("reprocessBody", { form: form.name, count: form.submissionCount }) : t("fullCatchUpBody", { form: form.name })}</p>
        </ConfirmDialog>
      ) : null}
    </div>
  );
}
