"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { can } from "@mdp/shared";
import { SessionProvider, useSession } from "../auth/SessionProvider";
import { apiFetch } from "../lib/api";
import { ROLE_LABEL_KEY } from "../lib/roles";
import { isActive, visibleNav, type NavItem } from "../nav";
import type { ClientUser } from "../types";
import { fetchSummary } from "../../workflow/api";
import { DataStateProvider } from "../context/DataStateContext";
import { DemoModeProvider } from "../context/DemoModeContext";
import { ProjectContextProvider, useProjectContext } from "../context/ProjectContext";
import { AlertsBell } from "./AlertsBell";
import { ContextBar } from "./ContextBar";
import { NavIcon } from "./Icons";
import { OfflineBanner } from "./OfflineBanner";
import { LocaleSwitcher, ThemeToggle } from "./PreferenceControls";

const GROUPS = ["monitoring", "workflow", "system"] as const;

function BrandLogo() {
  const t = useTranslations("shell");
  return (
    // The visible product name and subtitle are the accessible name (WCAG 2.5.3: no label that hides the visible text).
    <Link href="/" className="shell-brand">
      {/* Single substitution point for the logo (00-design-system.md section 6): the MDP monogram. */}
      <img src="/brand/mdp-mark.svg" alt="" width={38} height={32} />
      <span className="shell-product">
        <b>{t("product")}</b>
        <small>{t("productSub")}</small>
      </span>
    </Link>
  );
}

function UserMenu({ onPersistLocale }: { onPersistLocale: (locale: string) => void }) {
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
        className="shell-avatar"
        title={user.name}
        aria-expanded={open}
        aria-haspopup="true"
        aria-controls="user-menu"
        // The initials are visible text, so they open the accessible name (WCAG 2.5.3), then the purpose of the button.
        aria-label={`${initials || "?"} ${t("userMenu")}`}
        onClick={() => setOpen((v) => !v)}
      >
        <span aria-hidden="true">{initials || "?"}</span>
      </button>
      {open ? (
        <div id="user-menu" className="shell-menu shell-menu-end">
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
          <p>
            <Link href="/account/security">{t("securityLink")}</Link>
          </p>
          <p>
            <Link href="/account/notifications">{t("notif.menuLink")}</Link>
          </p>
          <LocaleSwitcher onPersist={onPersistLocale} />
          <button type="button" className="ui-btn" onClick={signOut}>
            {t("signOut")}
          </button>
        </div>
      ) : null}
    </div>
  );
}

function NavList({ items, pathname, short, pending }: { items: NavItem[]; pathname: string; short?: boolean; pending: number }) {
  const t = useTranslations("shell");
  return (
    <ul>
      {items.map((item) => (
        <li key={item.key}>
          <Link
            href={item.href}
            aria-current={isActive(item, pathname) ? "page" : undefined}
            // The badge is visual only, but the visible text ("Validation 2") must open the accessible name (WCAG 2.5.3):
            // "Validation 2 lots à valider", with the same label as the one displayed (short or long).
            aria-label={item.key === "validation" && pending > 0 ? `${short ? t(`navShort.${item.key}`) : t(`nav.${item.key}`)} ${t("pendingLots", { count: pending })}` : undefined}
          >
            {short ? null : <NavIcon name={item.key} />}
            <span>{short ? t(`navShort.${item.key}`) : t(`nav.${item.key}`)}</span>
            {item.key === "validation" && pending > 0 ? (
              <span className="shell-nav-count" aria-hidden="true">
                {pending}
              </span>
            ) : null}
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** Number of lots waiting for a decision (under review at the mission or at the regional level), from the API summary shared with the validation screen. */
function usePendingLots(enabled: boolean): number {
  const { projectId, projectsLoading } = useProjectContext();
  const summary = useQuery({
    queryKey: ["workflow", "summary", projectId],
    queryFn: ({ signal }) => fetchSummary(projectId, signal),
    enabled: enabled && !projectsLoading,
    retry: false,
  });
  return (summary.data?.states ?? []).filter((s) => s.state === "under_review" || s.state === "regional_review").reduce((n, s) => n + s.datasets, 0);
}

function DemoBadge() {
  const t = useTranslations("shell");
  return (
    <span className="shell-demo-badge" title={t("demoBadgeHint")}>
      {t("demoBadge")}
    </span>
  );
}

function ShellFrame({ children, demo = false }: { children: ReactNode; demo?: boolean }) {
  const t = useTranslations("shell");
  const tc = useTranslations("common");
  const pathname = usePathname();
  const { user } = useSession();
  const items = visibleNav(user);
  const pending = usePendingLots(items.some((i) => i.key === "validation"));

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
        {demo ? <DemoBadge /> : null}
        <ContextBar />
        <div className="shell-actions">
          <AlertsBell />
          <ThemeToggle />
          <UserMenu onPersistLocale={persistLocale} />
        </div>
      </header>
      <div className="shell-body">
        <nav className="shell-sidenav" aria-label={t("nav.label")}>
          {GROUPS.map((group) => {
            const groupItems = items.filter((i) => i.group === group);
            if (groupItems.length === 0) return null;
            return (
              <div key={group}>
                <h2>{t(`nav.group.${group}`)}</h2>
                <NavList items={groupItems} pathname={pathname} pending={pending} />
              </div>
            );
          })}
          <div className="shell-sidenav-foot">
            <img className="shell-iom shell-iom-light" src="/brand/iom-logo-75-blue.svg" alt={t("brand.alt")} width={97} height={24} />
            <img className="shell-iom shell-iom-dark" src="/brand/iom-logo-75-white.svg" alt="" width={97} height={24} />
          </div>
        </nav>
        <main id="main" className="shell-main" tabIndex={-1}>
          <OfflineBanner />
          {children}
        </main>
      </div>
      <nav className="shell-bottomnav" aria-label={t("nav.label")}>
        <NavList items={items} pathname={pathname} pending={pending} short />
      </nav>
    </>
  );
}

export function Shell({ user, expiresAt, demo = false, children }: { user: ClientUser; expiresAt: string; demo?: boolean; children: ReactNode }) {
  return (
    <SessionProvider user={user} expiresAt={expiresAt}>
      <DemoModeProvider demo={demo}>
        <ProjectContextProvider>
          <DataStateProvider>
            <ShellFrame demo={demo}>{children}</ShellFrame>
          </DataStateProvider>
        </ProjectContextProvider>
      </DemoModeProvider>
    </SessionProvider>
  );
}
