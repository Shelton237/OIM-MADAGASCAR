"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";

/**
 * "Flux et analyses" has three screens (reference mock-up 09): the overview of the flows of the project, the
 * monitoring points one by one, and the surveys. This strip switches between them.
 */
export function FlowsTabs() {
  const t = useTranslations("flows.tabs");
  const pathname = usePathname() ?? "";
  const tabs = [
    { href: "/flows", label: t("overview") },
    { href: "/fmp", label: t("points") },
    { href: "/fms", label: t("surveys") },
  ];
  return (
    <nav className="dsb-flowtabs" aria-label={t("label")}>
      <ul>
        {tabs.map((tab) => (
          <li key={tab.href}>
            <Link href={tab.href} aria-current={pathname === tab.href || pathname.startsWith(`${tab.href}/`) ? "page" : undefined}>
              {tab.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
