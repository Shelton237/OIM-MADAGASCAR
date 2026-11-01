import { renderAlertEmail } from "@mdp/analytics";
import type { OutboundMessage } from "@mdp/db";
import type { AlertNotificationPayload, GatewayEvent, IngestionNotificationPayload, NotificationEvent, NotificationPayload, TemplateVariable } from "@mdp/shared";
import { renderNotification } from "../templates";

/**
 * Wording of the gateway messages (R-NF-17: French and English). E-mail keeps the historical texts of each domain
 * (workflow: ../templates.ts, alerts: @mdp/analytics). Short texts (SMS, WhatsApp, Teams, webhook) carry one line and a
 * deep link, never respondent-level data and never comment text.
 */

type Locale = "fr" | "en";

const WORKFLOW_EVENTS: readonly string[] = ["dataset_awaiting_review", "dataset_awaiting_regional_review", "comment_added", "dataset_validated", "dataset_rejected", "dataset_changed_after_validation"];
const ALERT_KIND: Partial<Record<GatewayEvent, "raised" | "repeated" | "escalated">> = { alert_raised: "raised", alert_repeated: "repeated", alert_escalated: "escalated" };

/** Strips line breaks and control characters (header injection, template parameters). */
export function oneLine(s: unknown, max = 300): string {
  return [...String(s ?? "")]
    .map((ch) => (ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 ? " " : ch))
    .join("")
    .replace(/\s{2,}/g, " ")
    .trim()
    .slice(0, max);
}

const T = {
  fr: {
    workflow: {
      dataset_awaiting_review: "Lot {code} ({project}) en attente de relecture",
      dataset_awaiting_regional_review: "Lot {code} ({project}) en attente de validation régionale",
      comment_added: "Nouveau commentaire sur le lot {code} ({project})",
      dataset_validated: "Lot {code} ({project}) validé",
      dataset_rejected: "Lot {code} ({project}) rejeté",
      dataset_changed_after_validation: "Lot {code} ({project}) modifié dans KoBo après validation : retour en relecture",
    } as Record<NotificationEvent, string>,
    alert: { raised: "Alerte", repeated: "Rappel d'alerte", escalated: "Alerte non prise en charge" },
    critical: "CRITIQUE",
    ack: "Accuser réception",
    open: "Ouvrir",
    code: "Votre code de vérification MDP est {code}. Il expire dans 10 minutes. Ne le communiquez à personne.",
    codeSubject: "Code de vérification",
    cap: "Plafond mensuel atteint pour le canal {channel} ({used} / {cap} unités) : les envois sur ce canal sont suspendus jusqu'au mois prochain.",
    capSubject: "Plafond de notifications atteint",
    test: "Message de test de la plateforme MDP : ce canal fonctionne.",
    testSubject: "Message de test",
    mfaReset:
      "Un administrateur a réinitialisé la vérification en deux étapes de votre compte MDP : vos sessions ont été fermées et votre application d'authentification ne fonctionne plus. Reconnectez-vous avec votre mot de passe, puis enregistrez de nouveau un appareil depuis Mon compte > Sécurité. Si vous n'êtes pas à l'origine de cette demande, prévenez immédiatement un administrateur.",
    mfaResetSubject: "Vérification en deux étapes réinitialisée",
    report: "Un rapport est disponible",
    digest: "{count} notifications",
    digestIntro: "Résumé de vos notifications :",
    prefs: "Vous pouvez modifier vos préférences de notification dans votre profil.",
  },
  en: {
    workflow: {
      dataset_awaiting_review: "Dataset {code} ({project}) awaiting review",
      dataset_awaiting_regional_review: "Dataset {code} ({project}) awaiting regional validation",
      comment_added: "New comment on dataset {code} ({project})",
      dataset_validated: "Dataset {code} ({project}) validated",
      dataset_rejected: "Dataset {code} ({project}) rejected",
      dataset_changed_after_validation: "Dataset {code} ({project}) changed in KoBo after validation: back under review",
    } as Record<NotificationEvent, string>,
    alert: { raised: "Alert", repeated: "Alert reminder", escalated: "Alert not acknowledged" },
    critical: "CRITICAL",
    ack: "Acknowledge",
    open: "Open",
    code: "Your MDP verification code is {code}. It expires in 10 minutes. Do not share it.",
    codeSubject: "Verification code",
    cap: "Monthly cap reached for the {channel} channel ({used} / {cap} units): messages on this channel are suspended until next month.",
    capSubject: "Notification cap reached",
    test: "Test message from the MDP platform: this channel works.",
    testSubject: "Test message",
    mfaReset:
      "An administrator reset the two-step verification of your MDP account: your sessions were closed and your authenticator application no longer works. Sign in again with your password, then register a device again from My account > Security. If you did not ask for this, tell an administrator immediately.",
    mfaResetSubject: "Two-step verification reset",
    report: "A report is available",
    digest: "{count} notifications",
    digestIntro: "Summary of your notifications:",
    prefs: "You can change your notification preferences in your profile.",
  },
} as const;

const fill = (t: string, v: Record<string, string | number>) => t.replace(/\{(\w+)\}/g, (_, k: string) => String(v[k] ?? ""));

/** One-line title of a single event. */
export function shortTitle(event: GatewayEvent, payload: Record<string, unknown>, locale: Locale): string {
  const t = T[locale];
  if (WORKFLOW_EVENTS.includes(event)) {
    const p = payload as unknown as NotificationPayload;
    return oneLine(fill(t.workflow[event as NotificationEvent], { code: oneLine(p.datasetCode, 60), project: oneLine(p.projectName, 80) }));
  }
  const kind = ALERT_KIND[event];
  if (kind) {
    const p = payload as unknown as AlertNotificationPayload;
    const name = locale === "en" ? (p.indicatorName?.en ?? p.indicatorName?.fr) : p.indicatorName?.fr;
    const value = p.value === null || p.value === undefined ? "-" : new Intl.NumberFormat(locale === "en" ? "en-GB" : "fr-FR", { maximumFractionDigits: 2 }).format(p.value);
    const sev = p.severity === "critical" ? ` ${t.critical}` : "";
    const sep = locale === "en" ? ": " : " : ";
    return oneLine(`${t.alert[kind]}${sev}${sep}${name ?? p.thresholdName} - ${p.targetName ?? "National"} = ${value}`);
  }
  if (event === "ingestion_failure") return oneLine((payload as unknown as IngestionNotificationPayload).subject, 160);
  if (event === "report_ready") return t.report;
  if (event === "channel_cap_reached") return t.capSubject;
  if (event === "channel_test") return t.testSubject;
  if (event === "contact_verification") return t.codeSubject;
  if (event === "mfa_reset") return t.mfaResetSubject;
  return "MDP";
}

/** Short text for SMS, WhatsApp parameters, Teams and webhooks: one line, then the link. */
export function shortText(m: OutboundMessage): string {
  const t = T[m.locale];
  if (m.event === "contact_verification") return fill(t.code, { code: m.code ?? "" });
  if (m.event === "channel_test") return t.test;
  if (m.event === "mfa_reset") return `${t.mfaReset} ${m.link}`;
  if (m.event === "channel_cap_reached") {
    const p = m.payload as { channel?: string; usedUnits?: number; capUnits?: number };
    return fill(t.cap, { channel: p.channel ?? "-", used: p.usedUnits ?? 0, cap: p.capUnits ?? 0 });
  }
  if (m.digest && m.digest.length > 1) return `MDP: ${fill(t.digest, { count: m.digest.length })}. ${m.link}`;
  const link = m.ackLink ? `${t.ack}: ${m.ackLink}` : m.link;
  return `MDP: ${shortTitle(m.event, m.payload, m.locale)}. ${link}`;
}

/** Variables available to WhatsApp template parameters and HTTP body templates. */
export function templateVariables(m: OutboundMessage): Record<TemplateVariable, string> {
  const p = m.payload as { projectName?: string; severity?: string };
  return {
    title: m.digest && m.digest.length > 1 ? fill(T[m.locale].digest, { count: m.digest.length }) : shortTitle(m.event, m.payload, m.locale),
    text: shortText(m),
    link: m.ackLink ?? m.link,
    code: m.code ?? "",
    project: oneLine(p.projectName ?? "", 100),
    severity: oneLine(p.severity ?? "", 20),
    event: m.event,
    name: oneLine(m.recipient.name ?? "", 100),
  };
}

/** E-mail subject and body. */
export function renderEmail(m: OutboundMessage, baseUrl: string): { subject: string; text: string } {
  const t = T[m.locale];
  if (m.digest && m.digest.length > 1) {
    const lines = m.digest.map((d) => `- ${shortTitle(d.event, d.payload, m.locale)}\n  ${d.link}`);
    return { subject: `[MDP] ${fill(t.digest, { count: m.digest.length })}`, text: [t.digestIntro, "", ...lines, "", t.prefs].join("\n") };
  }
  if (WORKFLOW_EVENTS.includes(m.event)) {
    return renderNotification(
      {
        outboxId: m.outboxIds[0] ?? 0,
        event: m.event as NotificationEvent,
        channel: "email",
        recipient: { userId: m.recipient.userId ?? "", email: m.recipient.email ?? "", name: m.recipient.name ?? "", locale: m.locale },
        payload: m.payload as unknown as NotificationPayload,
      },
      baseUrl,
    );
  }
  const kind = ALERT_KIND[m.event];
  if (kind) return renderAlertEmail({ kind, payload: m.payload as unknown as AlertNotificationPayload, ackLink: m.ackLink, link: m.link });
  if (m.event === "ingestion_failure") {
    const p = m.payload as unknown as IngestionNotificationPayload;
    return { subject: oneLine(p.subject, 200), text: `${p.text}\n\n${m.link}` };
  }
  if (m.event === "contact_verification") return { subject: `[MDP] ${t.codeSubject}`, text: shortText(m) };
  const subject = `[MDP] ${shortTitle(m.event, m.payload, m.locale)}`;
  return { subject: oneLine(subject, 200), text: `${shortText(m)}\n\n${t.prefs}` };
}
