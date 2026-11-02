import type { Action } from "@mdp/shared";

export type SectionKey = "kobo" | "forms" | "geo" | "thresholds" | "export" | "feed" | "users" | "settings" | "notifications" | "audit";

export interface AdminSection {
  key: SectionKey;
  href: string;
  /** Shown when the user holds at least one of these actions (global, or on some project). Server checks again. */
  anyOf: readonly Action[];
}

/**
 * Sections of the console (docs/design/06-administration.md section 2). A project manager sees the sections
 * scoped to their projects; the rest is for administrators.
 */
export const ADMIN_SECTIONS: readonly AdminSection[] = [
  { key: "kobo", href: "/admin/kobo", anyOf: ["connector:manage"] },
  { key: "forms", href: "/admin/forms", anyOf: ["form:map"] },
  { key: "geo", href: "/admin/geo", anyOf: ["connector:manage", "form:map"] },
  { key: "thresholds", href: "/admin/thresholds", anyOf: ["threshold:manage"] },
  { key: "export", href: "/admin/export", anyOf: ["connector:manage"] },
  // Validated data feed (ADR-0029): administrators and project managers issue partner tokens for their projects.
  { key: "feed", href: "/admin/feed", anyOf: ["connector:manage", "project:update"] },
  { key: "users", href: "/admin/users", anyOf: ["user:manage"] },
  { key: "settings", href: "/admin/settings", anyOf: ["settings:manage"] },
  { key: "notifications", href: "/admin/notifications", anyOf: ["settings:manage"] },
  { key: "audit", href: "/admin/audit", anyOf: ["audit:read_all"] },
];

export function sectionByKey(key: SectionKey): AdminSection {
  return ADMIN_SECTIONS.find((s) => s.key === key) as AdminSection;
}
