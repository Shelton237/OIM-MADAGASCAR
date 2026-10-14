"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/features/shell/ui/Button";
import { Dialog } from "@/features/shell/ui/Dialog";
import { FormError } from "@/features/shell/ui/Fields";
import { useToast } from "@/features/shell/ui/Toast";
import { fetchAiPayload, fetchAiSettings, setAiEnabled, type ReportParametersBody } from "./api";

/** Payload sent to the AI provider, readable and selectable (R-RP-7). Opening it sends nothing. */
export function AiPayloadDialog({
  projectId,
  templateId,
  parameters,
  onClose,
}: {
  projectId: string;
  templateId: string;
  parameters: ReportParametersBody;
  onClose: () => void;
}) {
  const t = useTranslations("rep.ai");
  const payload = useQuery({
    queryKey: ["reports", "ai-payload", projectId, templateId, parameters],
    queryFn: () => fetchAiPayload({ projectId, templateId, parameters }),
  });
  return (
    <Dialog title={t("payloadTitle")} onClose={onClose}>
      <p className="small">{t("payloadIntro")}</p>
      {payload.isPending ? <p role="status">{t("payloadLoading")}</p> : null}
      {payload.isError ? <FormError>{t("payloadError")}</FormError> : null}
      {payload.data ? (
        <>
          <p className="small">{t("payloadTarget", { provider: payload.data.provider, model: payload.data.model })}</p>
          <pre className="rep-payload" tabIndex={0} aria-label={t("payloadTitle")}>
            {JSON.stringify(payload.data.payload, null, 2)}
          </pre>
          {payload.data.systemPrompt ? (
            <>
              <p className="small">{t("systemPromptTitle")}</p>
              <pre className="rep-payload" tabIndex={0} aria-label={t("systemPromptTitle")}>
                {payload.data.systemPrompt}
              </pre>
            </>
          ) : null}
        </>
      ) : null}
    </Dialog>
  );
}

/**
 * AI assistance switch (R-RP-5): off by default, only available when the administrator allowed it for the project.
 * Switching on first shows what will be sent and requires confirmation.
 */
export function AiCard({
  projectId,
  templateId,
  parameters,
  disabledReason,
}: {
  projectId: string;
  templateId: string | null;
  parameters: ReportParametersBody | null;
  disabledReason?: string;
}) {
  const t = useTranslations("rep.ai");
  const tc = useTranslations("common");
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const [confirming, setConfirming] = useState(false);
  const [viewing, setViewing] = useState(false);

  const settings = useQuery({ queryKey: ["reports", "ai", projectId], queryFn: ({ signal }) => fetchAiSettings(projectId, signal), retry: false });
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => setAiEnabled(projectId, enabled),
    onSuccess: async (_d, enabled) => {
      setConfirming(false);
      notify(enabled ? t("enabledToast") : t("disabledToast"));
      await queryClient.invalidateQueries({ queryKey: ["reports", "ai", projectId] });
    },
    onError: () => notify(t("toggleFailed"), "error"),
  });

  const s = settings.data;
  const available = Boolean(s?.allowed);
  const on = Boolean(s?.enabled);
  const canPreview = Boolean(templateId && parameters);

  return (
    <div className="rep-ai" role="group" aria-labelledby="ai-title">
      <p id="ai-title" className="rep-lbl">
        {t("label")}
      </p>
      {settings.isPending ? (
        <p className="small">{tc("loading")}</p>
      ) : (
        <>
          <div className="rep-ai-row">
            <button
              type="button"
              className="rep-pill"
              data-on={on}
              aria-pressed={on}
              aria-describedby="ai-note"
              disabled={!available}
              onClick={() => (on ? toggle.mutate(false) : setConfirming(true))}
            >
              {on ? t("on") : t("off")}
            </button>
            <p id="ai-note" className="rep-note">
              {available ? t("note") : t("disabledProject")}
            </p>
          </div>
          {available ? (
            <>
              {s?.provider ? <p className="tiny">{t("providerLine", { provider: s.provider, model: s.model ?? "" })}</p> : null}
              <Button size="sm" disabled={!canPreview} onClick={() => setViewing(true)} aria-describedby={canPreview ? undefined : "ai-why"}>
                {t("viewPayload")}
              </Button>
              {!canPreview ? (
                <span id="ai-why" className="tiny">
                  {disabledReason}
                </span>
              ) : null}
            </>
          ) : null}
        </>
      )}
      {confirming && s ? (
        <Dialog title={t("confirmTitle")} onClose={() => setConfirming(false)} hideClose>
          <p>{t("confirmBody", { provider: s.provider ?? "-", model: s.model ?? "-" })}</p>
          {toggle.isError ? <FormError>{t("toggleFailed")}</FormError> : null}
          <div className="ui-dialog-actions">
            <Button data-autofocus onClick={() => setConfirming(false)}>
              {tc("cancel")}
            </Button>
            {canPreview ? <Button onClick={() => setViewing(true)}>{t("viewPayload")}</Button> : null}
            <Button variant="primary" disabled={toggle.isPending} onClick={() => toggle.mutate(true)}>
              {t("confirmEnable")}
            </Button>
          </div>
        </Dialog>
      ) : null}
      {viewing && templateId && parameters ? (
        <AiPayloadDialog projectId={projectId} templateId={templateId} parameters={parameters} onClose={() => setViewing(false)} />
      ) : null}
    </div>
  );
}
