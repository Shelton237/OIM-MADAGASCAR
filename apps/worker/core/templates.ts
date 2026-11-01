import type { NotificationEvent, NotificationMessage } from "@mdp/shared";

/** Plain-text notification content, FR and EN (R-NF-17). No comment text: only a deep link (R-VW-6). */

type Locale = "fr" | "en";

const SUBJECT: Record<Locale, Record<NotificationEvent, string>> = {
  fr: {
    dataset_awaiting_review: "Lot {code} en attente de relecture",
    dataset_awaiting_regional_review: "Lot {code} en attente de validation régionale",
    comment_added: "Nouveau commentaire sur le lot {code}",
    dataset_validated: "Lot {code} validé",
    dataset_rejected: "Lot {code} rejeté",
    dataset_changed_after_validation: "Lot {code} modifié après validation",
  },
  en: {
    dataset_awaiting_review: "Dataset {code} awaiting review",
    dataset_awaiting_regional_review: "Dataset {code} awaiting regional validation",
    comment_added: "New comment on dataset {code}",
    dataset_validated: "Dataset {code} validated",
    dataset_rejected: "Dataset {code} rejected",
    dataset_changed_after_validation: "Dataset {code} changed after validation",
  },
};

const BODY: Record<Locale, Record<NotificationEvent, string>> = {
  fr: {
    dataset_awaiting_review: "{actor} a soumis le lot {code} ({project}) à la relecture.",
    dataset_awaiting_regional_review: "{actor} a transmis le lot {code} ({project}) à la validation régionale.",
    comment_added: "{actor} a commenté le lot {code} ({project}).",
    dataset_validated: "{actor} a validé le lot {code} ({project}).",
    dataset_rejected: "{actor} a rejeté le lot {code} ({project}).",
    dataset_changed_after_validation: "Des enregistrements du lot {code} ({project}) ont changé dans KoBo après sa validation : le lot est repassé en relecture.",
  },
  en: {
    dataset_awaiting_review: "{actor} submitted dataset {code} ({project}) for review.",
    dataset_awaiting_regional_review: "{actor} passed dataset {code} ({project}) to the regional validation.",
    comment_added: "{actor} commented on dataset {code} ({project}).",
    dataset_validated: "{actor} validated dataset {code} ({project}).",
    dataset_rejected: "{actor} rejected dataset {code} ({project}).",
    dataset_changed_after_validation: "Records of dataset {code} ({project}) changed in KoBo after its validation: the dataset is back under review.",
  },
};

const OPEN: Record<Locale, string> = { fr: "Ouvrir dans la plateforme", en: "Open in the platform" };
const REASON: Record<Locale, string> = { fr: "Motif", en: "Reason" };
const PREFS: Record<Locale, string> = {
  fr: "Vous pouvez modifier vos préférences de notification dans le menu utilisateur.",
  en: "You can change your notification preferences in the user menu.",
};
const UNKNOWN_ACTOR: Record<Locale, string> = { fr: "Un utilisateur", en: "A user" };

function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, k: string) => values[k] ?? "");
}

/** Strips line breaks so user-controlled values cannot inject mail headers. */
function oneLine(s: string): string {
  return s.replace(/[\r\n]+/g, " ").trim();
}

export function renderNotification(message: NotificationMessage, baseUrl: string): { subject: string; text: string } {
  const locale = message.recipient.locale;
  const p = message.payload;
  const values = {
    code: oneLine(p.datasetCode),
    project: oneLine(p.projectName),
    actor: oneLine(p.actorName ?? UNKNOWN_ACTOR[locale]),
  };
  const link = new URL(p.link, baseUrl).toString();
  const lines = [fill(BODY[locale][message.event], values)];
  if (p.reason) lines.push(`${REASON[locale]}: ${p.reason}`);
  lines.push("", `${OPEN[locale]}: ${link}`, "", PREFS[locale]);
  return { subject: fill(SUBJECT[locale][message.event], values), text: lines.join("\n") };
}
