import baseEn from "./en.json";
import baseFr from "./fr.json";
import dashboardsEn from "./parts/dashboards.en.json";
import dashboardsFr from "./parts/dashboards.fr.json";
import adminEn from "./parts/admin.en.json";
import adminFr from "./parts/admin.fr.json";
import reportsEn from "./parts/reports.en.json";
import reportsFr from "./parts/reports.fr.json";
import shellEn from "./parts/shell.en.json";
import shellFr from "./parts/shell.fr.json";
import workflowEn from "./parts/workflow.en.json";
import workflowFr from "./parts/workflow.fr.json";
import privacyEn from "./parts/privacy.en.json";
import privacyFr from "./parts/privacy.fr.json";

type Tree = { [key: string]: string | Tree };

function isTree(value: unknown): value is Tree {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Deep merge; later parts win. Each feature owns a part file so parallel work never collides on one big file. */
export function mergeMessages(...parts: Tree[]): Tree {
  const out: Tree = {};
  for (const part of parts) {
    for (const [key, value] of Object.entries(part)) {
      const current = out[key];
      out[key] = isTree(value) && isTree(current) ? mergeMessages(current, value) : value;
    }
  }
  return out;
}

export const MESSAGES = {
  fr: mergeMessages(baseFr as Tree, shellFr as Tree, workflowFr as Tree, reportsFr as Tree, adminFr as Tree, dashboardsFr as Tree, privacyFr as Tree),
  en: mergeMessages(baseEn as Tree, shellEn as Tree, workflowEn as Tree, reportsEn as Tree, adminEn as Tree, dashboardsEn as Tree, privacyEn as Tree),
} as const;

export type AppLocale = keyof typeof MESSAGES;

export function getMessages(locale: AppLocale) {
  return MESSAGES[locale];
}
