import { MAP_MESSAGES } from "../../features/map/messages";
import { MESSAGES, mergeMessages, type AppLocale } from "../../messages";

/**
 * Interface texts of the campaign come from the same message files as the application (apps/web/messages and the
 * map feature), so a reworded label updates the tests at once and nothing business-related is duplicated here
 * (CLAUDE.md section 4).
 */
type Tree = { [key: string]: string | Tree };

const ALL: Record<AppLocale, Tree> = {
  fr: mergeMessages(MESSAGES.fr as Tree, MAP_MESSAGES.fr as Tree),
  en: mergeMessages(MESSAGES.en as Tree, MAP_MESSAGES.en as Tree),
};

export function msg(path: string, locale: AppLocale = "fr", values: Record<string, string | number> = {}): string {
  let node: string | Tree | undefined = ALL[locale];
  for (const part of path.split(".")) {
    if (typeof node !== "object" || node === null) break;
    node = node[part];
  }
  if (typeof node !== "string") throw new Error(`Missing message ${locale}:${path}`);
  // Simple substitution of {name}; plural and select forms are not needed for the labels the tests look up.
  return node.replace(/\{(\w+)\}/g, (m, key: string) => (key in values ? String(values[key]) : m));
}
