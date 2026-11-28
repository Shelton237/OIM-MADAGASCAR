"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import type { Action } from "@mdp/shared";
import { useSession } from "@/features/shell/auth/SessionProvider";
import { canAnyOf } from "@/features/shell/lib/access";
import { OpenGlyph } from "@/features/shell/ui/Glyph";

type HubKey = "kobo" | "forms" | "export" | "feed" | "geo" | "projects" | "thresholds" | "users" | "audit" | "notifications" | "settings";

interface HubCard {
  key: HubKey;
  href: string;
  anyOf?: readonly Action[];
}

/**
 * Sections of the administration, grouped by purpose. Only screens that exist are listed, with the same rights as
 * ADMIN_SECTIONS (a test keeps both in step); the server still checks every page and API route.
 */
export const HUB_GROUPS: readonly { key: "collect" | "territory" | "access" | "system"; cards: readonly HubCard[] }[] = [
  {
    key: "collect",
    cards: [
      { key: "kobo", href: "/admin/kobo", anyOf: ["connector:manage"] },
      { key: "forms", href: "/admin/forms", anyOf: ["form:map"] },
      { key: "export", href: "/admin/export", anyOf: ["connector:manage"] },
      { key: "feed", href: "/admin/feed", anyOf: ["connector:manage", "project:update"] },
    ],
  },
  {
    key: "territory",
    cards: [
      { key: "geo", href: "/admin/geo", anyOf: ["connector:manage", "form:map"] },
      { key: "projects", href: "/projects" },
      { key: "thresholds", href: "/admin/thresholds", anyOf: ["threshold:manage"] },
    ],
  },
  {
    key: "access",
    cards: [
      { key: "users", href: "/admin/users", anyOf: ["user:manage"] },
      { key: "audit", href: "/admin/audit", anyOf: ["audit:read_all"] },
    ],
  },
  {
    key: "system",
    cards: [
      { key: "notifications", href: "/admin/notifications", anyOf: ["settings:manage"] },
      { key: "settings", href: "/admin/settings", anyOf: ["settings:manage"] },
    ],
  },
];

const fold = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();

/** Hub of the administration: every setting screen as a card, by group, with a search box. */
export function AdminHub() {
  const t = useTranslations("adm.hub");
  const { user } = useSession();
  const [query, setQuery] = useState("");
  const groups = useMemo(() => {
    const q = fold(query.trim());
    return HUB_GROUPS.map((g) => ({
      key: g.key,
      cards: g.cards
        .filter((c) => !c.anyOf || canAnyOf(user, c.anyOf))
        .filter((c) => !q || fold(`${t(`card.${c.key}.title`)} ${t(`card.${c.key}.text`)}`).includes(q)),
    })).filter((g) => g.cards.length > 0);
  }, [query, user, t]);

  return (
    <section className="adm-hub" aria-label={t("label")}>
      <div className="ui-field adm-hub-search">
        <label className="sr-only" htmlFor="adm-hub-search">
          {t("search")}
        </label>
        <input id="adm-hub-search" type="search" className="ui-input" placeholder={t("search")} value={query} onChange={(e) => setQuery(e.target.value)} autoComplete="off" />
      </div>
      {groups.length === 0 ? (
        <p className="small" role="status">
          {t("none")}
        </p>
      ) : (
        groups.map((g) => (
          <section key={g.key} className="adm-hub-group" aria-labelledby={`adm-hub-${g.key}`}>
            <h2 id={`adm-hub-${g.key}`}>{t(`group.${g.key}`)}</h2>
            <ul className="adm-hub-cards">
              {g.cards.map((c) => (
                <li key={c.key}>
                  <Link href={c.href} className="adm-hub-card">
                    <span className="adm-hub-text">
                      <b>{t(`card.${c.key}.title`)}</b>
                      <span className="small">{t(`card.${c.key}.text`)}</span>
                    </span>
                    <OpenGlyph />
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
    </section>
  );
}
