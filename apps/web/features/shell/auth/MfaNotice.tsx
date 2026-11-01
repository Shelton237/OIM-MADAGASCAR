"use client";

import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import { Banner } from "../ui/Tags";

/** Grace-period reminder shown on every screen to a user whose role requires a second factor (ADR-0028). */
export function MfaNotice({ graceEndsAt }: { graceEndsAt: string }) {
  const t = useTranslations("auth.security.obligation");
  const format = useFormatter();
  return (
    <Banner tone="warning">
      {t("grace", { date: format.dateTime(new Date(graceEndsAt), { dateStyle: "long" }) })} <Link href="/account/security">{t("enrolLink")}</Link>
    </Banner>
  );
}
