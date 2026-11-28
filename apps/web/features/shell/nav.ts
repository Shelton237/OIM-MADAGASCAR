import type { Action } from "@mdp/shared";
import { canAnyOf } from "./lib/access";
import type { ClientUser } from "./types";

export interface NavItem {
  key: "dashboard" | "fmp" | "fms" | "validation" | "reports" | "admin";
  href: string;
  group: "monitoring" | "workflow" | "system";
  /** False until the owning feature ships its screens; such entries are not rendered. */
  ready: boolean;
  /**
   * The entry is shown when the user holds at least one of these actions (globally for global actions,
   * on at least one project for project actions). Interface hint only; the server enforces access.
   */
  anyOf?: readonly Action[];
}

/** Actions that open at least one section of the administration console. */
export const ADMIN_ENTRY_ACTIONS: readonly Action[] = [
  "user:manage",
  "audit:read_all",
  "connector:manage",
  "settings:manage",
  "form:map",
  "threshold:manage",
];

/** Single registry of navigation entries. Feature owners flip `ready` when their routes exist. */
export const NAV_ITEMS: readonly NavItem[] = [
  { key: "dashboard", href: "/", group: "monitoring", ready: true },
  { key: "fmp", href: "/fmp", group: "monitoring", ready: true },
  { key: "fms", href: "/fms", group: "monitoring", ready: true },
  { key: "validation", href: "/validation", group: "workflow", ready: true, anyOf: ["data:read"] },
  { key: "reports", href: "/reports", group: "workflow", ready: true, anyOf: ["report:draft", "data:read"] },
  { key: "admin", href: "/admin", group: "system", ready: true, anyOf: ADMIN_ENTRY_ACTIONS },
];

export function visibleNav(user: ClientUser, items: readonly NavItem[] = NAV_ITEMS): NavItem[] {
  return items.filter((item) => item.ready && (!item.anyOf || canAnyOf(user, item.anyOf)));
}

export function isActive(item: NavItem, pathname: string): boolean {
  return item.href === "/" ? pathname === "/" : pathname === item.href || pathname.startsWith(`${item.href}/`);
}

export type SideKey = "home" | "projects" | "dashboard" | "map" | "flows" | "data" | "validation" | "reports" | "admin";

export interface SideEntry {
  key: SideKey;
  href: string;
  /** Other routes that keep this entry highlighted (the health survey belongs to "Flux et analyses"). */
  also?: readonly string[];
  /** Same rule as NavItem.anyOf. Absent: every signed-in user. */
  anyOf?: readonly Action[];
}

/**
 * Side navigation of wide screens, in the order of the reference mock-ups (docs/design/maquettes-20261125): one flat
 * list, the same on every screen. Administration is a single entry that opens a hub of cards; its sections are reached
 * from there. Small screens keep the six entries of NAV_ITEMS in the bottom bar. Hint only: the server enforces access.
 */
export const SIDE_NAV: readonly SideEntry[] = [
  { key: "home", href: "/home" },
  { key: "projects", href: "/projects" },
  { key: "dashboard", href: "/" },
  { key: "map", href: "/map" },
  { key: "flows", href: "/flows", also: ["/fmp", "/fms"] },
  { key: "data", href: "/collection" },
  { key: "validation", href: "/validation", anyOf: ["data:read"] },
  { key: "reports", href: "/reports", anyOf: ["report:draft", "data:read"] },
  { key: "admin", href: "/admin", anyOf: ADMIN_ENTRY_ACTIONS },
];

export function visibleSideNav(user: ClientUser): SideEntry[] {
  return SIDE_NAV.filter((e) => !e.anyOf || canAnyOf(user, e.anyOf));
}

export function isSideActive(entry: SideEntry, pathname: string): boolean {
  if (entry.href === "/") return pathname === "/";
  return [entry.href, ...(entry.also ?? [])].some((href) => pathname === href || pathname.startsWith(`${href}/`));
}
