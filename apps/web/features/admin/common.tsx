"use client";

import { useFormatter } from "next-intl";

/** Date and time in the display zone, or a dash. */
export function useDateTime() {
  const format = useFormatter();
  return (iso: string | null | undefined) => (iso ? format.dateTime(new Date(iso), { dateStyle: "medium", timeStyle: "short" }) : "-");
}
