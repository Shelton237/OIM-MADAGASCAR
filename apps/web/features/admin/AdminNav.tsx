"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { can, type Action } from "@mdp/shared";
import { useSession } from "@/features/shell/auth/SessionProvider";

interface Section {
  key: "users" | "audit";
  href: string;
  permission: Action;
}

/** Sections that exist so far. Other sections of 06-administration.md are added by their own tickets. */
const SECTIONS: readonly Section[] = [
  { key: "users", href: "/admin/users", permission: "user:manage" },
  { key: "audit", href: "/admin/audit", permission: "audit:read_all" },
];

export function AdminNav() {
  const t = useTranslations("adm");
  const pathname = usePathname();
  const { user } = useSession();
  return (
    <nav className="adm-nav" aria-label={t("nav.label")}>
      <ul>
        {SECTIONS.filter((s) => can(user, s.permission)).map((s) => (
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
