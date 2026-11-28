"use client";

import { useTranslations } from "next-intl";

/** Origin of a line of the collection log in words, with the technical code as tooltip; an unknown code is shown as is. */
export function LogSourceLabel({ source }: { source: string }) {
  const t = useTranslations("adm.logSource");
  return <span title={source}>{t.has(source) ? t(source) : source}</span>;
}
