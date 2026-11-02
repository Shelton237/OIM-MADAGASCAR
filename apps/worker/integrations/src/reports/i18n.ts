/**
 * Texts written by the platform into generated files and e-mails, in the language of the report (`parameters.locale`).
 * The interface texts live in apps/web/messages; these are the few strings the worker writes itself. Business labels
 * (sections, captions, indicator names) come from the project configuration, never from here.
 *
 * Deliverables exist in French, English and Malagasy (ADR-0030); e-mails stay in French or English, the languages of
 * the interface and of the recipients' accounts (`mailMessages`).
 */

import { toReportLocale, type ReportLocale } from "@mdp/shared";

export { REPORT_LOCALES, toReportLocale } from "@mdp/shared";
export type { ReportLocale } from "@mdp/shared";

/** Languages of the e-mails: those of the interface. */
export type MailLocale = "fr" | "en";

/**
 * Intl locales of the numbers of each report language. Malagasy documents of the administration follow the French
 * conventions (space as thousands separator, comma as decimal mark): `fr-MG`, not CLDR's `mg` (which groups with a
 * comma and uses a point).
 */
export const INTL_NUMBER_LOCALE: Record<ReportLocale, string> = { fr: "fr-FR", en: "en-GB", mg: "fr-MG" };

/** Intl locales of the dates: `mg` gives the Malagasy month names (Janoary, Febroary, Martsa...). */
export const INTL_DATE_LOCALE: Record<ReportLocale, string> = { fr: "fr-FR", en: "en-GB", mg: "mg-MG" };

/** Language tag written in Word and PowerPoint runs (`w:lang`, `a:rPr lang`), so proofing tools pick the right dictionary. */
export const OFFICE_LANG: Record<ReportLocale, string> = { fr: "fr-FR", en: "en-GB", mg: "mg-MG" };

/** Percentage sign: "38 %" with a no-break space in French and Malagasy, "38%" in English. */
export const percentSign = (locale: ReportLocale): string => (locale === "en" ? "%" : "\u00a0%");

/** Language of the e-mails for a report language: Malagasy reports are announced in French (interface languages only). */
export const mailLocaleOf = (locale: ReportLocale | undefined | null): MailLocale => (locale === "en" ? "en" : "fr");

/** Name of each deliverable language in each interface language (Reports screen, version history, e-mails). */
export const REPORT_LANGUAGE_NAMES: Record<MailLocale, Record<ReportLocale, string>> = {
  fr: { fr: "français", en: "anglais", mg: "malagasy" },
  en: { fr: "French", en: "English", mg: "Malagasy" },
};

export interface ReportMessages {
  draftPending: string;
  draftReviewed: string;
  notice: string;
  none: string;
  /** Paragraph of a section "to be written" that nobody wrote yet. */
  manualPending: string;
  /** Word used by the layout tokens whose unit is "pour cent". */
  perCent: string;
  /** Numbers written in words (layout tokens `format: words`), index = value. */
  numberWords: readonly string[];
  staff(enumerators: number, supervisors: number): string;
  /** "Entrées : 8 157" (French typography) or "Entries: 8,157". */
  labelValue(label: string, value: string): string;
  chartNoData: string;
  chartOther: string;
  /** Series name of a chart made of the totals of several indicators. */
  chartTotals: string;
  /** "38,2 % (sur 1 234)": a share followed by its denominator (R-RP-6, figures with their base). */
  shareOf(share: string, base: string): string;
  /** Watermark written on every slide of a presentation that includes provisional data. */
  draftStamp: string;
  chartCategory: string;
  chartDate: string;
  chartSheet(n: number): string;
  chartSheetNote(sheet: string): string;
  severity: Record<"warning" | "critical", string>;
  alertStatus: Record<"open" | "acknowledged" | "resolved", string>;
  periodRange(start: string, end: string): string;
}

export interface MailMessages {
  subject(title: string, period: string): string;
  greeting: string;
  intro(title: string, period: string, start: string, end: string): string;
  basis(validatedOnly: boolean, submissions: number | null): string;
  asOf(date: string): string;
  attachments(names: string): string;
  /** Introduction of the download links used instead of attachments that are too large. */
  links(expires: string): string;
  /** Intro sentence when the files are links rather than attachments. */
  introLinks(title: string, period: string, start: string, end: string): string;
  /** Warning of a distribution that explicitly allows provisional figures. */
  provisional: string;
  /** Language of the attached files when it is not the language of the e-mail ("Langue du document : malagasy."). */
  fileLanguage(language: string): string;
  footer: string;
}

const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`;

const FR: ReportMessages = {
  draftPending: "Brouillon IA - à relire",
  draftReviewed: "Brouillon IA - relu",
  notice: "Données provisoires : ce document inclut des données non encore validées.",
  none: "-",
  manualPending: "(Section à rédiger par la mission.)",
  perCent: "pour cent",
  numberWords: ["zéro", "un", "deux", "trois", "quatre", "cinq", "six", "sept", "huit", "neuf", "dix", "onze", "douze", "treize", "quatorze", "quinze", "seize"],
  staff: (e, s) => `${plural(e, "enquêteur", "enquêteurs")} et ${plural(s, "superviseur", "superviseurs")}`,
  labelValue: (label, value) => `${label} : ${value}`,
  chartNoData: "(Aucune donnée pour ce graphique.)",
  chartOther: "Autres",
  chartTotals: "Total",
  shareOf: (share, base) => `${share} (sur ${base})`,
  draftStamp: "BROUILLON - données provisoires, non validées",
  chartCategory: "Catégorie",
  chartDate: "Date",
  chartSheet: (n) => `Graphique ${n}`,
  chartSheetNote: (sheet) => `Graphique : voir l'onglet « ${sheet} »`,
  severity: { warning: "Avertissement", critical: "Critique" },
  alertStatus: { open: "Ouverte", acknowledged: "Prise en compte", resolved: "Résolue" },
  periodRange: (start, end) => `du ${start} au ${end}`,
};

const EN: ReportMessages = {
  draftPending: "AI draft - to be reviewed",
  draftReviewed: "AI draft - reviewed",
  notice: "Provisional data: this document includes data that is not yet validated.",
  none: "-",
  manualPending: "(Section to be written by the mission.)",
  perCent: "per cent",
  numberWords: ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen"],
  staff: (e, s) => `${plural(e, "enumerator", "enumerators")} and ${plural(s, "supervisor", "supervisors")}`,
  labelValue: (label, value) => `${label}: ${value}`,
  chartNoData: "(No data for this chart.)",
  chartOther: "Other",
  chartTotals: "Total",
  shareOf: (share, base) => `${share} (of ${base})`,
  draftStamp: "DRAFT - provisional data, not validated",
  chartCategory: "Category",
  chartDate: "Date",
  chartSheet: (n) => `Chart ${n}`,
  chartSheetNote: (sheet) => `Chart: see the "${sheet}" sheet`,
  severity: { warning: "Warning", critical: "Critical" },
  alertStatus: { open: "Open", acknowledged: "Acknowledged", resolved: "Resolved" },
  periodRange: (start, end) => `from ${start} to ${end}`,
};

/**
 * Malagasy (official Malagasy, administrative register). Nouns do not inflect for number: counts are written after
 * the noun ("mpanadihady 3"). Numbers follow the French conventions (INTL_NUMBER_LOCALE).
 */
const MG: ReportMessages = {
  draftPending: "Volavola IA - mbola hojerena",
  draftReviewed: "Volavola IA - efa nojerena",
  notice: "Angona vonjimaika : misy angona mbola tsy nohamarinina ao amin'ity antontan-taratasy ity.",
  none: "-",
  manualPending: "(Fizarana hosoratan'ny misiona.)",
  perCent: "isan-jato",
  numberWords: [
    "aotra",
    "iray",
    "roa",
    "telo",
    "efatra",
    "dimy",
    "enina",
    "fito",
    "valo",
    "sivy",
    "folo",
    "iraika ambin'ny folo",
    "roa ambin'ny folo",
    "telo ambin'ny folo",
    "efatra ambin'ny folo",
    "dimy ambin'ny folo",
    "enina ambin'ny folo",
  ],
  staff: (e, s) => `mpanadihady ${e} sy mpanara-maso ${s}`,
  labelValue: (label, value) => `${label} : ${value}`,
  chartNoData: "(Tsy misy angona ho an'ity kisary ity.)",
  chartOther: "Hafa",
  chartTotals: "Fitambarany",
  shareOf: (share, base) => `${share} (amin'ny ${base})`,
  draftStamp: "VOLAVOLA - angona vonjimaika, mbola tsy nohamarinina",
  chartCategory: "Sokajy",
  chartDate: "Daty",
  chartSheet: (n) => `Kisary ${n}`,
  chartSheetNote: (sheet) => `Kisary : jereo ny takelaka « ${sheet} »`,
  severity: { warning: "Fampitandremana", critical: "Mafy" },
  alertStatus: { open: "Misokatra", acknowledged: "Noraisina", resolved: "Voavaha" },
  periodRange: (start, end) => `manomboka ny ${start} ka hatramin'ny ${end}`,
};

const MAIL_FR: MailMessages = {
  subject: (title, period) => `${title} - ${period}`,
  greeting: "Bonjour,",
  intro: (title, period, start, end) => `Veuillez trouver ci-joint « ${title} » pour la période ${period} (du ${start} au ${end}).`,
  basis: (validatedOnly, n) =>
    `Base : ${validatedOnly ? "lots validés et publiés" : "tous les lots, y compris provisoires"}${n === null ? "" : ` (${plural(n, "soumission", "soumissions")})`}.`,
  asOf: (date) => `Données arrêtées au ${date}.`,
  attachments: (names) => `Pièces jointes : ${names}`,
  links: (expires) => `Les fichiers sont trop volumineux pour être joints. Liens de téléchargement (valables jusqu'au ${expires}) :`,
  introLinks: (title, period, start, end) => `« ${title} » est disponible pour la période ${period} (du ${start} au ${end}).`,
  provisional: "ATTENTION : ce rapport inclut des données provisoires, non encore validées. Ne pas diffuser au-delà des destinataires.",
  fileLanguage: (language) => `Langue du document : ${language}.`,
  footer: "Ce message est envoyé automatiquement par la plateforme de données. Le document ne contient que des données agrégées. Merci de ne pas répondre à ce message.",
};

const MAIL_EN: MailMessages = {
  subject: (title, period) => `${title} - ${period}`,
  greeting: "Hello,",
  intro: (title, period, start, end) => `Please find attached "${title}" for the period ${period} (${start} to ${end}).`,
  basis: (validatedOnly, n) =>
    `Basis: ${validatedOnly ? "validated and published batches" : "all batches, provisional included"}${n === null ? "" : ` (${plural(n, "submission", "submissions")})`}.`,
  asOf: (date) => `Data as of ${date}.`,
  attachments: (names) => `Attachments: ${names}`,
  links: (expires) => `The files are too large to be attached. Download links (valid until ${expires}):`,
  introLinks: (title, period, start, end) => `"${title}" is available for the period ${period} (${start} to ${end}).`,
  provisional: "WARNING: this report includes provisional data that is not yet validated. Do not forward beyond the recipients.",
  fileLanguage: (language) => `Language of the document: ${language}.`,
  footer: "This message is sent automatically by the data platform. The document only contains aggregated data. Please do not reply to this message.",
};

const TABLE: Record<ReportLocale, ReportMessages> = { fr: FR, en: EN, mg: MG };
const MAIL: Record<MailLocale, MailMessages> = { fr: MAIL_FR, en: MAIL_EN };

/** Texts written in the files, in the language of the report (French when unknown). */
export function reportMessages(locale: string | undefined | null): ReportMessages {
  return TABLE[toReportLocale(locale)];
}

/** Texts of the distribution e-mails: French or English, whatever the language of the attached files. */
export function mailMessages(locale: string | undefined | null): MailMessages {
  return MAIL[mailLocaleOf(toReportLocale(locale))];
}
