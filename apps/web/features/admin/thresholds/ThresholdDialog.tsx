"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isEmailRecipient, PROJECT_ROLES, UNIT_LEVELS, type CreateThresholdInput, type ProjectRole, type ThresholdView, type UnitLevel } from "@mdp/shared";
import { ROLE_LABEL_KEY } from "@/features/shell/lib/roles";
import { Button } from "@/features/shell/ui/Button";
import { Dialog } from "@/features/shell/ui/Dialog";
import { CheckField, FormError, SelectField, TextField } from "@/features/shell/ui/Fields";
import { useToast } from "@/features/shell/ui/Toast";
import { adminErrorMessage } from "../errors";
import { UnclaimedIssues, useFieldErrors } from "../field-errors";
import { createThreshold, fetchIndicators, updateThreshold } from "./api";

type RuleType = "absolute" | "relative";

/** Body paths shown next to a control; other server issues (projectId, states...) are listed under the form error. */
const THRESHOLD_FIELDS = [
  "name",
  "indicatorId",
  "rule.value",
  "rule.operator",
  "rule.percent",
  "rule.minCurrent",
  "rule.zeroBaselineValue",
  "rule.days",
  "rule.windowDays",
  "minRepeatMinutes",
  "targetLevel",
  "targetIds",
  "overrides",
  "severity",
  "recipients",
] as const;

/**
 * Create or edit a threshold (R-AL-1 to R-AL-3, R-AL-8). Absolute: exceeds X over N days. Relative: rises by more than
 * X % over N days. Every change is audited by the server with previous and new values (R-AL-6).
 */
export function ThresholdDialog({ projectId, threshold, onClose }: { projectId: string; threshold?: ThresholdView; onClose: () => void }) {
  const t = useTranslations("adm.thr");
  const te = useTranslations("adm.errors");
  const tf = useTranslations("adm.fieldErrors");
  const tc = useTranslations("common");
  const tn = useTranslations("adm.notif.thresholds");
  const tr = useTranslations("adm.role");
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const rule = threshold?.rule;

  const [name, setName] = useState(threshold?.name ?? "");
  const [indicatorId, setIndicatorId] = useState(threshold?.indicatorId ?? "");
  const [type, setType] = useState<RuleType>(rule?.type ?? "relative");
  const [value, setValue] = useState(rule?.type === "absolute" ? String(rule.value) : "");
  const [percent, setPercent] = useState(rule?.type === "relative" ? String(rule.percent) : "");
  const [days, setDays] = useState(String(rule?.type === "relative" ? rule.days : rule?.type === "absolute" ? rule.windowDays : 7));
  const [level, setLevel] = useState<UnitLevel>(threshold?.targetLevel ?? "district");
  const [severity, setSeverity] = useState<"warning" | "critical">(threshold?.severity ?? "warning");
  const [hours, setHours] = useState(String((threshold?.minRepeatMinutes ?? 1440) / 60));
  const [recipients, setRecipients] = useState((threshold?.recipients ?? []).filter(isEmailRecipient).map((r) => r.address).join(", "));
  // Users and roles (notification gateway, ADR-0021) follow their own channel preferences; user entries set through the API are kept.
  const [roles, setRoles] = useState<ProjectRole[]>((threshold?.recipients ?? []).flatMap((r) => (r.kind === "role" ? [r.role] : [])));
  const keptUsers = (threshold?.recipients ?? []).filter((r) => r.kind === "user");
  const [enabled, setEnabled] = useState(threshold?.enabled ?? true);
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const server = useFieldErrors();

  const indicators = useQuery({ queryKey: ["admin", "indicators", projectId], queryFn: ({ signal }) => fetchIndicators(projectId, signal) });

  const save = useMutation({
    mutationFn: (body: CreateThresholdInput) => (threshold ? updateThreshold(threshold.id, body) : createThreshold(body)),
    onSuccess: async () => {
      notify(te("savedLogged"));
      await queryClient.invalidateQueries({ queryKey: ["admin", "thresholds"] });
      onClose();
    },
    onError: (e) => {
      const fields = server.capture(e);
      setError(Object.keys(fields).length > 0 ? tf("fix") : adminErrorMessage(te, e));
    },
  });

  const errors = {
    name: !name.trim() ? t("errors.name") : null,
    indicator: !indicatorId ? t("errors.indicator") : null,
    value: type === "absolute" ? (value === "" || Number.isNaN(Number(value)) ? t("errors.number") : null) : !(Number(percent) > 0) ? t("errors.percent") : null,
    days: !(Number.isInteger(Number(days)) && Number(days) >= 1 && Number(days) <= 90) ? t("errors.days") : null,
    hours: Number.isNaN(Number(hours)) || Number(hours) < 0 ? t("errors.number") : null,
  };
  const invalid = Object.values(errors).some(Boolean);

  function submit() {
    setTouched(true);
    server.clear();
    setError(null);
    if (invalid) return;
    const body: CreateThresholdInput = {
      projectId,
      name: name.trim(),
      indicatorId,
      rule:
        type === "absolute"
          ? { type: "absolute", operator: "gt", value: Number(value), windowDays: Number(days) }
          : { type: "relative", percent: Number(percent), days: Number(days), minCurrent: 1, zeroBaselineValue: null },
      targetLevel: level,
      targetIds: threshold?.targetIds ?? null,
      overrides: threshold?.overrides ?? [],
      severity,
      minRepeatMinutes: Math.round(Number(hours) * 60),
      recipients: [
        ...keptUsers,
        ...roles.map((role) => ({ kind: "role" as const, role })),
        ...recipients
          .split(",")
          .map((r) => r.trim())
          .filter(Boolean)
          .map((address) => ({ channel: "email" as const, address })),
      ],
      states: threshold?.states ?? ["ingested", "provisional", "under_review", "regional_review", "validated", "published"],
      enabled,
    };
    save.mutate(body);
  }

  return (
    <Dialog title={threshold ? t("editTitle") : t("addTitle")} onClose={onClose} hideClose>
      {error ? <FormError>{error}</FormError> : null}
      <UnclaimedIssues issues={server.issues} claimed={THRESHOLD_FIELDS} />
      <TextField label={t("name")} value={name} error={(touched ? errors.name : null) ?? server.fieldError("name")} onChange={(e) => setName(e.target.value)} />
      <SelectField label={t("col.indicator")} value={indicatorId} error={(touched ? errors.indicator : null) ?? server.fieldError("indicatorId")} onChange={(e) => setIndicatorId(e.target.value)}>
        <option value="">{t("chooseIndicator")}</option>
        {(indicators.data?.items ?? []).map((i) => (
          <option key={i.id} value={i.id}>
            {i.name}
          </option>
        ))}
      </SelectField>
      <SelectField label={t("typeLabel")} value={type} onChange={(e) => setType(e.target.value as RuleType)}>
        <option value="relative">{t("typeOption.relative")}</option>
        <option value="absolute">{t("typeOption.absolute")}</option>
      </SelectField>
      {type === "absolute" ? (
        <TextField label={t("valueLabel")} type="number" value={value} error={(touched ? errors.value : null) ?? server.fieldError("rule.value", "rule.operator")} onChange={(e) => setValue(e.target.value)} />
      ) : (
        <TextField label={t("percentLabel")} type="number" min={1} value={percent} error={(touched ? errors.value : null) ?? server.fieldError("rule.percent", "rule.minCurrent", "rule.zeroBaselineValue")} onChange={(e) => setPercent(e.target.value)} />
      )}
      <TextField label={t("daysLabel")} type="number" min={1} max={90} value={days} error={(touched ? errors.days : null) ?? server.fieldError("rule.days", "rule.windowDays")} onChange={(e) => setDays(e.target.value)} />
      <SelectField label={t("level")} value={level} error={server.fieldError("targetLevel", "targetIds", "overrides")} onChange={(e) => setLevel(e.target.value as UnitLevel)}>
        {UNIT_LEVELS.map((l) => (
          <option key={l} value={l}>
            {t(`levelOption.${l}`)}
          </option>
        ))}
      </SelectField>
      <SelectField label={t("severity")} value={severity} error={server.fieldError("severity")} onChange={(e) => setSeverity(e.target.value as "warning" | "critical")}>
        <option value="warning">{t("severityOption.warning")}</option>
        <option value="critical">{t("severityOption.critical")}</option>
      </SelectField>
      <TextField label={t("minInterval")} help={t("minIntervalHelp")} type="number" min={0} value={hours} error={(touched ? errors.hours : null) ?? server.fieldError("minRepeatMinutes")} onChange={(e) => setHours(e.target.value)} />
      <fieldset className="ui-field">
        <legend className="ui-label">{tn("roles")}</legend>
        {PROJECT_ROLES.map((role) => (
          <CheckField
            key={role}
            label={tr(ROLE_LABEL_KEY[role])}
            checked={roles.includes(role)}
            onChange={(e) => setRoles(e.target.checked ? [...roles, role] : roles.filter((x) => x !== role))}
          />
        ))}
        <span className="ui-help">{tn("rolesHelp")}</span>
      </fieldset>
      <TextField label={t("col.recipients")} help={t("channelHelp")} value={recipients} error={server.fieldError("recipients")} onChange={(e) => setRecipients(e.target.value)} />
      {keptUsers.length ? <p className="small">{tn("usersKept", { count: keptUsers.length })}</p> : null}
      <CheckField label={t("enabled")} checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
      <div className="ui-dialog-actions">
        <Button onClick={onClose} disabled={save.isPending}>
          {tc("cancel")}
        </Button>
        <Button variant="primary" onClick={submit} disabled={save.isPending}>
          {tc("save")}
        </Button>
      </div>
    </Dialog>
  );
}
