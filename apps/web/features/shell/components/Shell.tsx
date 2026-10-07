"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { can } from "@mdp/shared";
import { SessionProvider, useSession } from "../auth/SessionProvider";
import { apiFetch } from "../lib/api";
import { ROLE_LABEL_KEY } from "../lib/roles";
import { isActive, visibleNav, type NavItem } from "../nav";
import type { ClientUser } from "../types";
import { DataStateProvider } from "../context/DataStateContext";
import { ProjectContextProvider } from "../context/ProjectContext";
import { AlertsBell } from "./AlertsBell";
import { ContextBar } from "./ContextBar";
import { LocaleSwitcher, ThemeToggle } from "./PreferenceControls";

const GROUPS = ["monitoring", "workflow", "system"] as const;

function BrandLogo() {
  const t = useTranslations("shell");
  return (
    <Link href="/" className="shell-brand">
      {/* Single substitution point for the logo (00-design-system.md section 6). */}
      <img src="/brand/iom-logo-75-white.svg" alt={t("brand.alt")} width={129} height={32} />
    </Link>
  );
}

function UserMenu() {
  const t = useTranslations("shell");
  const tr = useTranslations("adm.role");
  const { user } = useSession();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const roles = Array.from(new Set(user.memberships.map((m) => m.role)));
  const initials = user.name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join("");

  async function signOut() {
    try {
      await apiFetch("/auth/logout", { method: "POST" });
    } catch {
      // The session may already be gone; either way the user ends up on the login page.
    }
    window.location.assign("/login?reason=signed_out");
  }

  return (
    <div className="shell-usermenu" ref={ref}>
      <button
        type="button"
        className="shell-topbtn"
        aria-expanded={open}
        aria-haspopup="true"
        aria-controls="user-menu"
        aria-label={t("userMenu")}
        onClick={() => setOpen((v) => !v)}
      >
        <span aria-hidden="true">{initials || "?"}</span>
      </button>
      {open ? (
        <div id="user-menu" className="shell-menu">
          <p>
            <strong>{user.name}</strong>
            <br />
            <span className="small">{user.email}</span>
          </p>
          <p className="small">
            {t("roleLine", {
              roles: roles.length ? roles.map((r) => tr(ROLE_LABEL_KEY[r])).join(", ") : t("noRole"),
            })}
          </p>
          <p>
            <Link href="/change-password">{t("changePassword")}</Link>
          </p>
          <button type="button" className="ui-btn" onClick={signOut}>
            {t("signOut")}
          </button>
        </div>
      ) : null}
    </div>
  );
}

function NavList({ items, pathname, short }: { items: NavItem[]; pathname: string; short?: boolean }) {
  const t = useTranslations("shell");
  return (
    <ul>
      {items.map((item) => (
        <li key={item.key}>
          <Link href={item.href} aria-current={isActive(item, pathname) ? "page" : undefined}>
            {short ? t(`navShort.${item.key}`) : t(`nav.${item.key}`)}
          </Link>
        </li>
      ))}
    </ul>
  );
}

function ShellFrame({ children }: { children: ReactNode }) {
  const t = useTranslations("shell");
  const tc = useTranslations("common");
  const pathname = usePathname();
  const { user } = useSession();
  const items = visibleNav(user);

  function persistLocale(locale: string) {
    // Only administrators may edit user records through the API; others keep the cookie preference.
    if (can(user, "user:manage")) {
      apiFetch(`/users/${user.id}`, { method: "PATCH", body: { locale } }).catch(() => undefined);
    }
  }

  return (
    <>
      <a href="#main" className="shell-skip">
        {tc("skipToContent")}
      </a>
      <header className="shell-topbar" role="banner">
        <BrandLogo />
        <div className="shell-product">
          {t("product")}
          <small>{t("productSub")}</small>
        </div>
        <div className="shell-spacer" />
        <div className="shell-actions">
          <AlertsBell />
          <ThemeToggle />
          <LocaleSwitcher onPersist={persistLocale} />
          <UserMenu />
        </div>
      </header>
      <ContextBar />
      <div className="shell-body">
        <nav className="shell-sidenav" aria-label={t("nav.label")}>
          {GROUPS.map((group) => {
            const groupItems = items.filter((i) => i.group === group);
            if (groupItems.length === 0) return null;
            return (
              <div key={group}>
                <h2>{t(`nav.group.${group}`)}</h2>
                <NavList items={groupItems} pathname={pathname} />
              </div>
            );
          })}
        </nav>
        <main id="main" className="shell-main" tabIndex={-1}>
          {children}
        </main>
      </div>
      <nav className="shell-bottomnav" aria-label={t("nav.label")}>
        <NavList items={items} pathname={pathname} short />
      </nav>
    </>
  );
}

export function Shell({ user, expiresAt, children }: { user: ClientUser; expiresAt: string; children: ReactNode }) {
  return (
    <SessionProvider user={user} expiresAt={expiresAt}>
      <ProjectContextProvider>
        <DataStateProvider>
          <ShellFrame>{children}</ShellFrame>
        </DataStateProvider>
      </ProjectContextProvider>
    </SessionProvider>
  );
}
