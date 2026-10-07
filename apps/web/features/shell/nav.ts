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
