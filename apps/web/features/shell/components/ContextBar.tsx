"use client";

import { useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { useSession } from "../auth/SessionProvider";
import { useDataState } from "../context/DataStateContext";
import { useProjectContext } from "../context/ProjectContext";
import { ROLE_LABEL_KEY } from "../lib/roles";

/**
 * Context bar under the top bar: project, round and (read-only) role. On narrow screens it collapses into a
 * "Context" panel so the round can still be changed on a phone (00-design-system.md 5.1).
 * The role comes from the session: it is displayed, never chosen here, because the server decides on every request.
 */
export function ContextBar() {
  const t = useTranslations("shell");
  const ts = useTranslations("state");
  const tr = useTranslations("adm.role");
  const format = useFormatter();
  const { user } = useSession();
  const ctx = useProjectContext();
  const { presence } = useDataState();
  const [open, setOpen] = useState(false);

  const roles = Array.from(
    new Set(user.memberships.filter((m) => m.projectId === null || m.projectId === ctx.projectId).map((m) => m.role)),
  );
  const chip = presence?.offscreen
    ? presence.share === null
      ? ts("banner.chipUnknown")
      : ts("banner.chip", { percent: format.number(presence.share, { style: "percent", maximumFractionDigits: 0 }) })
    : null;

  return (
    <div className="shell-context" role="region" aria-label={t("context")}>
      <button
        type="button"
        className="ui-btn shell-context-toggle"
        data-size="sm"
        aria-expanded={open}
        aria-controls="context-panel"
        onClick={() => setOpen((v) => !v)}
      >
        {t("context")}
      </button>
      <div id="context-panel" className="shell-context-panel" data-open={open}>
        <label className="shell-context-field">
          <span className="ui-label">{t("project")}</span>
          <select
            className="ui-input"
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
        <label className="shell-context-field">
          <span className="ui-label">{t("round")}</span>
          <select
            className="ui-input"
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
        <p className="shell-context-role small">
          <span className="ui-label">{t("role")}</span> <span>{roles.length ? roles.map((r) => tr(ROLE_LABEL_KEY[r])).join(", ") : t("noRole")}</span>
        </p>
      </div>
      {chip ? (
        <span className="ui-tag shell-context-chip" data-tone="warning" role="status">
          <span aria-hidden="true">&#9650;</span>
          {chip}
        </span>
      ) : null}
    </div>
  );
}
