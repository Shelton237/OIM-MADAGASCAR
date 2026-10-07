import { can, type Action } from "@mdp/shared";
import type { ClientUser } from "./types";

export interface NavItem {
  key: "dashboard" | "fmp" | "fms" | "validation" | "reports" | "admin";
  href: string;
  group: "monitoring" | "workflow" | "system";
  /** False until the owning feature ships its screens; such entries are not rendered. */
  ready: boolean;
  /** Global permission needed to see the entry (interface hint; the server enforces access). */
  permission?: Action;
}

/** Single registry of navigation entries. Feature owners flip `ready` when their routes exist. */
export const NAV_ITEMS: readonly NavItem[] = [
  { key: "dashboard", href: "/", group: "monitoring", ready: true },
  { key: "fmp", href: "/fmp", group: "monitoring", ready: false },
  { key: "fms", href: "/fms", group: "monitoring", ready: false },
  { key: "validation", href: "/validation", group: "workflow", ready: false },
  { key: "reports", href: "/reports", group: "workflow", ready: false },
  { key: "admin", href: "/admin", group: "system", ready: true, permission: "user:manage" },
];

export function visibleNav(user: ClientUser, items: readonly NavItem[] = NAV_ITEMS): NavItem[] {
  return items.filter((item) => item.ready && (!item.permission || can(user, item.permission)));
}

export function isActive(item: NavItem, pathname: string): boolean {
  return item.href === "/" ? pathname === "/" : pathname === item.href || pathname.startsWith(`${item.href}/`);
}
