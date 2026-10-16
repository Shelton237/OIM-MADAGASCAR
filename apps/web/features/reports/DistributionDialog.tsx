"use client";

import { useEffect, useId, useMemo, useState } from "react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { REPORT_FORMATS } from "@mdp/shared";
import { isApiError } from "@/features/shell/lib/api";
import { Button } from "@/features/shell/ui/Button";
import { Dialog } from "@/features/shell/ui/Dialog";
import { CheckField, FormError, SelectField, TextField } from "@/features/shell/ui/Fields";
import { ErrorState, LoadingState } from "@/features/shell/ui/States";
import { Banner, StatusTag, type Tone } from "@/features/shell/ui/Tags";
import { useToast } from "@/features/shell/ui/Toast";
import {
  fetchDeliveries,
  fetchDistribution,
  saveDistribution,
  sendDelivery,
  type Delivery,
  type DeliverySchedule,
  type DistributionBody,
  type FileFormat,
  type ReportTemplate,
} from "./api";

/** Same rule as the server (distribution.ts): a plain address, no display name. */
const EMAIL_RE = /^[^\s@<>(),;:"[\]\\]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
const MAX_RECIPIENTS = 50;

const STATUS: Record<Delivery["status"], { key: string; tone: Tone }> = {
  queued: { key: "statusQueued", tone: "neutral" },
  generating: { key: "statusGenerating", tone: "info" },
  retry_wait: { key: "statusRetry", tone: "warning" },
  sent: { key: "statusSent", tone: "success" },
  blocked: { key: "statusBlocked", tone: "warning" },
  failed: { key: "statusFailed", tone: "danger" },
};
const TRIGGER: Record<Delivery["trigger"], string> = { manual: "triggerManual", scheduled: "triggerScheduled", on_publish: "triggerOnPublish" };
const FORMAT_KEY: Record<FileFormat, string> = { docx: "formatDocx", xlsx: "formatXlsx", pptx: "formatPptx", pdf: "formatPdf" };
const ALL_FORMATS: FileFormat[] = [...REPORT_FORMATS, "pdf"];
const DEFAULT_SCHEDULE: DeliverySchedule = { frequency: "weekly", hour: 6, minute: 0, weekday: 1, periodType: "weekly" };

export function parseRecipients(text: string): { valid: string[]; invalid: string[] } {
  const items = text
    .split(/[\n,;]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const valid = [...new Set(items.filter((s) => s.length <= 254 && EMAIL_RE.test(s)))];
  return { valid, invalid: items.filter((s) => !(s.length <= 254 && EMAIL_RE.test(s))) };
}

/**
 * "Programmer / Diffuser" (bulletins): schedule and/or sending on publication, recipients, attachments, a manual
 * "send now" and the history of sendings. The server enforces every rule again (states, AI drafts, rights).
 */
export function DistributionDialog({
  reportId,
  templates,
  canPublish,
  onClose,
}: {
  reportId: string;
  /** Active templates of the screen, for the attachment of the other office format. */
  templates: ReportTemplate[];
  canPublish: boolean;
  onClose: () => void;
}) {
  const t = useTranslations("rep.dist");
  const tc = useTranslations("common");
  const format = useFormatter();
  const locale = useLocale();
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const recipientsId = useId();

  const view = useQuery({ queryKey: ["reports", "distribution", reportId], queryFn: ({ signal }) => fetchDistribution(reportId, signal) });
  const deliveries = useQuery({
    queryKey: ["reports", "deliveries", reportId],
    queryFn: ({ signal }) => fetchDeliveries(reportId, signal),
    refetchInterval: (q) => (q.state.data?.items.some((d) => d.status === "queued" || d.status === "generating" || d.status === "retry_wait") ? 4000 : false),
  });

  const [enabled, setEnabled] = useState(false);
  const [useSchedule, setUseSchedule] = useState(false);
  const [schedule, setSchedule] = useState<DeliverySchedule>(DEFAULT_SCHEDULE);
  const [onPublish, setOnPublish] = useState(false);
  const [recipientsText, setRecipientsText] = useState("");
  const [formats, setFormats] = useState<FileFormat[]>(["docx"]);
  const [annexTemplateId, setAnnexTemplateId] = useState<string | null>(null);
  const [allowProvisional, setAllowProvisional] = useState(false);
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Load the saved settings once.
  const loaded = view.data;
  useEffect(() => {
    if (!loaded) return;
    const d = loaded.distribution;
    setEnabled(Boolean(d?.enabled));
    setUseSchedule(Boolean(d?.schedule));
    setSchedule(d?.schedule ?? DEFAULT_SCHEDULE);
    setOnPublish(Boolean(d?.onPublish));
    setRecipientsText((d?.recipients ?? []).join("\n"));
    setFormats(d?.formats?.length ? d.formats : [loaded.templateFormat]);
    setAnnexTemplateId(d?.annexTemplateId ?? null);
    setAllowProvisional(Boolean(d?.allowProvisional));
  }, [loaded]);

  // Office formats other than the report's own: at most one of them, produced from an annex template of that format.
  const otherFormats: FileFormat[] = loaded ? REPORT_FORMATS.filter((f) => f !== loaded.templateFormat) : [];
  const otherFormat: FileFormat | null = formats.find((f) => otherFormats.includes(f)) ?? null;
  const annexChoices = useMemo(() => templates.filter((x) => x.active && x.format === otherFormat), [templates, otherFormat]);
  const recipients = parseRecipients(recipientsText);
  const wantsAnnex = otherFormat !== null;
  const pdfOn = Boolean(loaded?.capabilities.pdf);
  // Users chosen as recipients through the API are kept as they are (no picker on this screen yet).
  const userRecipients = loaded?.distribution?.recipientUserIds ?? [];
  const provisionalReport = Boolean(loaded && (loaded.provisional ?? !loaded.eligible));

  const problems: string[] = [];
  if (recipients.invalid.length) problems.push(t("invalidEmails", { list: recipients.invalid.slice(0, 5).join(", ") }));
  if (recipients.valid.length > MAX_RECIPIENTS) problems.push(t("tooMany"));
  if (!formats.length) problems.push(t("needFormat"));
  if (enabled && !useSchedule && !onPublish) problems.push(t("needTrigger"));
  if (enabled && recipients.valid.length === 0 && userRecipients.length === 0) problems.push(t("needRecipient"));
  if (provisionalReport && !allowProvisional) problems.push(t("needProvisionalChoice"));
  if (wantsAnnex && !annexTemplateId) problems.push(t("noAnnex"));

  const body = (): DistributionBody => ({
    enabled,
    schedule: useSchedule ? schedule : null,
    onPublish,
    recipients: recipients.valid,
    recipientUserIds: userRecipients,
    allowProvisional: provisionalReport && allowProvisional,
    formats: ALL_FORMATS.filter((f) => formats.includes(f)),
    annexTemplateId: wantsAnnex ? annexTemplateId : null,
  });

  const reason = (err: unknown) => (isApiError(err) ? err.message : tc("error"));
  const save = useMutation({
    mutationFn: () => saveDistribution(reportId, body()),
    onSuccess: async (next) => {
      setError(null);
      queryClient.setQueryData(["reports", "distribution", reportId], next);
      notify(t("saved"));
    },
    onError: (err) => setError(t("saveFailed", { reason: reason(err) })),
  });
  const send = useMutation({
    mutationFn: () => sendDelivery(reportId),
    onSuccess: async () => {
      setError(null);
      notify(t("sent"));
      await queryClient.invalidateQueries({ queryKey: ["reports", "deliveries", reportId] });
    },
    onError: (err) => setError(t("sendFailed", { reason: reason(err) })),
  });

  // Turning on a second "other" office format replaces the first: a distribution has one annex at most.
  const toggleFormat = (f: FileFormat, on: boolean) =>
    setFormats((cur) => (on ? [...new Set([...cur.filter((x) => !(otherFormats.includes(f) && otherFormats.includes(x))), f])] : cur.filter((x) => x !== f)));
  const weekdays = useMemo(
    () => [1, 2, 3, 4, 5, 6, 7].map((d) => ({ d, label: new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" }).format(new Date(Date.UTC(2024, 0, d))) })),
    [locale],
  );
  const locked = !canPublish;
  const saved = loaded?.distribution;

  return (
    <Dialog title={t("title")} onClose={onClose}>
      <p className="small">{t("intro")}</p>
      {view.isPending ? (
        <LoadingState rows={3} />
      ) : view.isError || !loaded ? (
        <ErrorState message={t("error")} onRetry={() => view.refetch()} />
      ) : (
        <form
          className="rep-dist"
          onSubmit={(e) => {
            e.preventDefault();
            setTouched(true);
            if (!problems.length) save.mutate();
          }}
        >
          {!canPublish ? <Banner tone="info">{t("noRight")}</Banner> : null}
          {provisionalReport ? (
            <div className="rep-dist-provisional">
              <Banner tone="warning">{t("notEligible")}</Banner>
              <CheckField
                label={t("allowProvisional")}
                checked={allowProvisional}
                disabled={locked}
                aria-describedby={`${recipientsId}-prov`}
                onChange={(e) => setAllowProvisional(e.target.checked)}
              />
              <p id={`${recipientsId}-prov`} className="small">
                {t("allowProvisionalHelp")}
              </p>
            </div>
          ) : null}
          {!loaded.capabilities.mail ? <Banner tone="warning">{t("mailOff")}</Banner> : null}

          <fieldset className="rep-dist-group" disabled={locked}>
            <legend className="rep-lbl">{t("triggers")}</legend>
            <CheckField label={t("enabled")} checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
            <CheckField label={t("schedule")} checked={useSchedule} onChange={(e) => setUseSchedule(e.target.checked)} />
            {useSchedule ? (
              <div className="rep-dist-grid">
                <SelectField
                  label={t("frequency")}
                  value={schedule.frequency}
                  onChange={(e) => setSchedule({ ...schedule, frequency: e.target.value as DeliverySchedule["frequency"] })}
                >
                  <option value="daily">{t("daily")}</option>
                  <option value="weekly">{t("weekly")}</option>
                  <option value="monthly">{t("monthly")}</option>
                </SelectField>
                {schedule.frequency === "weekly" ? (
                  <SelectField label={t("weekday")} value={String(schedule.weekday ?? 1)} onChange={(e) => setSchedule({ ...schedule, weekday: Number(e.target.value) })}>
                    {weekdays.map((w) => (
                      <option key={w.d} value={w.d}>
                        {w.label}
                      </option>
                    ))}
                  </SelectField>
                ) : null}
                {schedule.frequency === "monthly" ? (
                  <TextField
                    label={t("dayOfMonth")}
                    type="number"
                    min={1}
                    max={28}
                    value={schedule.dayOfMonth ?? 1}
                    onChange={(e) => setSchedule({ ...schedule, dayOfMonth: Math.min(28, Math.max(1, Number(e.target.value) || 1)) })}
                  />
                ) : null}
                <TextField
                  label={t("hour")}
                  type="number"
                  min={0}
                  max={23}
                  value={schedule.hour}
                  onChange={(e) => setSchedule({ ...schedule, hour: Math.min(23, Math.max(0, Number(e.target.value) || 0)) })}
                />
                <SelectField label={t("periodType")} value={schedule.periodType} onChange={(e) => setSchedule({ ...schedule, periodType: e.target.value as DeliverySchedule["periodType"] })}>
                  <option value="weekly">{t("periodWeekly")}</option>
                  <option value="monthly">{t("periodMonthly")}</option>
                  <option value="quarterly">{t("periodQuarterly")}</option>
                  <option value="yearly">{t("periodYearly")}</option>
                </SelectField>
              </div>
            ) : null}
            <CheckField label={t("onPublish")} checked={onPublish} onChange={(e) => setOnPublish(e.target.checked)} />
            {loaded.nextRunAt ? <p className="small">{t("nextRun", { date: format.dateTime(new Date(loaded.nextRunAt), { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }) })}</p> : null}
          </fieldset>

          <fieldset className="rep-dist-group" disabled={locked}>
            <legend className="rep-lbl">{t("formats")}</legend>
            <div className="rep-dist-formats">
              {ALL_FORMATS.map((f) =>
                f === "pdf" && !pdfOn ? null : (
                  <CheckField key={f} label={t(FORMAT_KEY[f])} checked={formats.includes(f)} onChange={(e) => toggleFormat(f, e.target.checked)} />
                ),
              )}
            </div>
            {!pdfOn ? <p className="tiny">{t("pdfOff")}</p> : null}
            {wantsAnnex ? (
              annexChoices.length ? (
                <SelectField label={t("annex")} value={annexTemplateId ?? ""} onChange={(e) => setAnnexTemplateId(e.target.value || null)}>
                  <option value="">-</option>
                  {annexChoices.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name} (v{x.version})
                    </option>
                  ))}
                </SelectField>
              ) : (
                <p className="small">{t("noAnnex")}</p>
              )
            ) : null}
          </fieldset>

          <div className="ui-field">
            <label className="ui-label" htmlFor={recipientsId}>
              {t("recipients")}
            </label>
            <textarea
              id={recipientsId}
              className="ui-input rep-dist-recipients"
              rows={4}
              value={recipientsText}
              disabled={locked}
              aria-describedby={`${recipientsId}-help`}
              aria-invalid={recipients.invalid.length ? true : undefined}
              onChange={(e) => setRecipientsText(e.target.value)}
            />
            <span id={`${recipientsId}-help`} className="ui-help">
              {t("recipientsHelp", { count: recipients.valid.length })}
              {userRecipients.length ? ` ${t("userRecipients", { count: userRecipients.length })}` : ""}
            </span>
          </div>

          {touched && problems.length ? <FormError>{problems.join(" ")}</FormError> : null}
          {error ? <FormError>{error}</FormError> : null}

          <div className="ui-dialog-actions">
            <Button
              disabled={locked || !saved || !loaded.capabilities.mail || send.isPending || (provisionalReport && !saved.allowProvisional)}
              aria-describedby={`${recipientsId}-send`}
              onClick={() => send.mutate()}
            >
              {t("sendNow")}
            </Button>
            <Button type="submit" variant="primary" disabled={locked || save.isPending}>
              {t("save")}
            </Button>
          </div>
          <p id={`${recipientsId}-send`} className="tiny">
            {t("sendNowHelp")}
          </p>
        </form>
      )}

      <section className="rep-dist-history" aria-labelledby={`${recipientsId}-history`}>
        <h3 id={`${recipientsId}-history`} className="rep-lbl">
          {t("history")}
        </h3>
        {deliveries.isPending ? (
          <LoadingState rows={1} />
        ) : deliveries.isError ? (
          <ErrorState message={t("error")} onRetry={() => deliveries.refetch()} />
        ) : !deliveries.data.items.length ? (
          <p className="small">{t("historyNone")}</p>
        ) : (
          <ul className="rep-versions">
            {deliveries.data.items.map((d) => (
              <li key={d.id} className="ui-card">
                <p>
                  <StatusTag tone={STATUS[d.status].tone}>{t(STATUS[d.status].key)}</StatusTag> <strong>{t(TRIGGER[d.trigger])}</strong>
                </p>
                <p className="small">
                  {t("historyLine", { date: format.dateTime(new Date(d.createdAt), { dateStyle: "medium", timeStyle: "short" }), period: d.period.label, count: d.recipients.length })}
                </p>
                {d.reason ? <p className="small">{t("reasonLabel", { reason: t.has(`reasons.${d.reason}`) ? t(`reasons.${d.reason}`) : d.reason })}</p> : null}
                {d.files.length ? <p className="tiny">{d.files.map((f) => f.name).join(", ")}</p> : null}
              </li>
            ))}
          </ul>
        )}
      </section>
    </Dialog>
  );
}
