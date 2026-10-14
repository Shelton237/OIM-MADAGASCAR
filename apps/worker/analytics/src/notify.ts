import type { AlertNotificationPayload } from "@mdp/shared";

/**
 * Wording of alert notifications (R-AL-7). Since the notification gateway (ADR-0021) the alert engine queues its
 * messages with enqueueNotification() (@mdp/db) and the single dispatcher of apps/worker/core delivers them on every
 * channel; this module only keeps the e-mail text, which belongs to the analytics domain. The former SMTP client and
 * dispatcher of this package are gone: one SMTP configuration (SMTP_*, including SMTP_SECURE) serves every message.
 */

export type { AlertNotificationPayload };

export interface AlertMessage {
  kind: "raised" | "repeated" | "escalated";
  payload: AlertNotificationPayload;
  /** Single-use acknowledgement link (user recipients only). */
  ackLink?: string | null;
  /** Absolute link to the alert; defaults to payload.link. */
  link?: string;
}

const fmt = (n: number | null) => (n === null ? "-" : new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 }).format(n));

/** Subject and body in French and English (recipient lists are not tied to a user locale). Aggregates only. */
export function renderAlertEmail(m: AlertMessage): { subject: string; text: string } {
  const p = m.payload;
  const where = p.targetName ?? "National";
  const sev = p.severity === "critical" ? "CRITIQUE / CRITICAL" : "Alerte / Alert";
  const name = p.indicatorName.fr;
  const nameEn = p.indicatorName.en ?? p.indicatorName.fr;
  const change = p.ruleType === "relative" && p.changePct !== null ? ` (${p.changePct >= 0 ? "+" : ""}${fmt(p.changePct)} %)` : "";
  const prefix = m.kind === "repeated" ? "[Rappel / Reminder] " : m.kind === "escalated" ? "[Escalade / Escalation] " : "";
  const subject = `${prefix}[${sev}] ${name} - ${where}`.replace(/[\r\n]+/g, " ");
  const escalated =
    m.kind === "escalated" && p.escalatedAfterMinutes
      ? [`Non prise en charge depuis ${p.escalatedAfterMinutes} min.`, `Not acknowledged for ${p.escalatedAfterMinutes} min.`]
      : [];
  const text = [
    `${prefix}Seuil dépassé : ${p.thresholdName}`,
    `Indicateur : ${name} - ${where}`,
    `Valeur : ${fmt(p.value)}${change}${p.baseline !== null ? `, période précédente : ${fmt(p.baseline)}` : ""}`,
    `Période : ${p.windowStart} au ${p.windowEnd}`,
    ...(escalated[0] ? [escalated[0]] : []),
    "",
    `${prefix}Threshold exceeded: ${p.thresholdName}`,
    `Indicator: ${nameEn} - ${where}`,
    `Value: ${fmt(p.value)}${change}${p.baseline !== null ? `, previous period: ${fmt(p.baseline)}` : ""}`,
    `Period: ${p.windowStart} to ${p.windowEnd}`,
    ...(escalated[1] ? [escalated[1]] : []),
    "",
    m.link ?? p.link,
    ...(m.ackLink ? ["", `Accuser réception / Acknowledge: ${m.ackLink}`] : []),
    "",
    "Données provisoires possibles / Data may be provisional.",
  ].join("\n");
  return { subject, text };
}
