"use client";

import { useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { useSession } from "../auth/SessionProvider";
import { useDataState } from "../context/DataStateContext";
import { useProjectContext } from "../context/ProjectContext";
import { ROLE_LABEL_KEY } from "../lib/roles";
import { WarningGlyph } from "../ui/Glyph";

/**
 * Context fields of the top bar: project, round and (read-only) role. On narrow screens they collapse into a
 * "Context" panel so the round can still be changed on a phone (00-design-system.md 5.1).
 * The role comes from the session: it is displayed, never chosen here, because the server decides on every request.
 */
export function ContextBar({ open: controlled, onOpenChange }: { open?: boolean; onOpenChange?: (open: boolean) => void } = {}) {
  const t = useTranslations("shell");
  const ts = useTranslations("state");
  const format = useFormatter();
  const { user } = useSession();
  const ctx = useProjectContext();
  const { presence } = useDataState();
  // The shell keeps the state when it moves the selectors from one place of the screen to another.
  const [own, setOwn] = useState(false);
  const open = controlled ?? own;
  const setOpen = (next: boolean) => (onOpenChange ?? setOwn)(next);

  const roles = Array.from(
    new Set(user.memberships.filter((m) => m.projectId === null || m.projectId === ctx.projectId).map((m) => m.role)),
  );
  const chip = presence?.offscreen
    ? presence.share === null
      ? ts("banner.chipUnknown")
      : ts("banner.chip", { percent: format.number(presence.share, { style: "percent", maximumFractionDigits: 0 }) })
    : null;

  return (
    <>
      <button
        type="button"
        className="shell-topbtn shell-context-toggle"
        aria-expanded={open}
        aria-controls="context-panel"
        onClick={() => setOpen(!open)}
      >
        {t("context")}
      </button>
      <div id="context-panel" className="shell-context-panel" role="group" aria-label={t("context")} data-open={open}>
        <label className="shell-sel">
          <span className="shell-sel-lbl">{t("project")}</span>
          <select
            value={ctx.projectId ?? ""}
            disabled={ctx.projectsLoading || ctx.projects.length === 0}
            onChange={(e) => ctx.setProjectId(e.target.value)}
          >
            {ctx.projects.length === 0 ? <option value="">{ctx.projectsLoading ? t("loadingShort") : t("noProject")}</option> : null}
            {ctx.projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label className="shell-sel" data-field="round">
          <span className="shell-sel-lbl">{t("round")}</span>
          <select
            value={ctx.roundId ?? ""}
            disabled={!ctx.projectId || ctx.roundsLoading}
            onChange={(e) => ctx.setRoundId(e.target.value || null)}
          >
            <option value="">{t("allRounds")}</option>
            {ctx.rounds.map((r) => (
              <option key={r.id} value={r.id}>
                {r.label}
              </option>
            ))}
          </select>
        </label>
        {chip ? (
          <span className="ui-tag shell-context-chip" data-tone="warning" role="status">
            <WarningGlyph size={12} />
            {chip}
          </span>
        ) : null}
      </div>
      <RoleBadge roles={roles} />
    </>
  );
}

/** Read-only role of the session for the project in focus. */
function RoleBadge({ roles }: { roles: readonly (keyof typeof ROLE_LABEL_KEY)[] }) {
  const t = useTranslations("shell");
  const tr = useTranslations("adm.role");
  return (
    <div className="shell-sel shell-sel-role">
      <span className="shell-sel-lbl">{t("role")}</span>
      <span className="shell-sel-value">{roles.length ? roles.map((r) => tr(ROLE_LABEL_KEY[r])).join(", ") : t("noRole")}</span>
    </div>
  );
}

/** The role alone, for the top bar: it stays visible on every screen, also where no selector is shown. */
export function SessionRole() {
  const { user } = useSession();
  const { projectId } = useProjectContext();
  const roles = Array.from(new Set(user.memberships.filter((m) => m.projectId === null || m.projectId === projectId).map((m) => m.role)));
  return <RoleBadge roles={roles} />;
}
