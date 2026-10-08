"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { useSession } from "@/features/shell/auth/SessionProvider";
import { canAnyOf } from "@/features/shell/lib/access";
import { ADMIN_SECTIONS } from "./sections";
import "./admin.css";

/** Console navigation: only the sections the user can open. The server re-checks every section and API call. */
export function AdminNav() {
  const t = useTranslations("adm");
  const pathname = usePathname();
  const { user } = useSession();
  return (
    <nav className="adm-nav" aria-label={t("nav.label")}>
      <ul>
        <li>
          <Link href="/admin" aria-current={pathname === "/admin" ? "page" : undefined}>
            {t("nav.overview")}
          </Link>
        </li>
        {ADMIN_SECTIONS.filter((s) => canAnyOf(user, s.anyOf)).map((s) => (
          <li key={s.key}>
            <Link href={s.href} aria-current={pathname === s.href || pathname.startsWith(`${s.href}/`) ? "page" : undefined}>
              {t(`nav.${s.key}`)}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
