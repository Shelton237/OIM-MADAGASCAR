"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useQuery } from "@tanstack/react-query";
import { can } from "@mdp/shared";
import { fetchDashboards, fetchForms, fetchSites } from "@/features/dashboards/api/endpoints";
import { formatIsoRange } from "@/features/dashboards/lib/format";
import { localized } from "@/features/dashboards/lib/localized";
import { useSession } from "@/features/shell/auth/SessionProvider";
import { useProjectContext } from "@/features/shell/context/ProjectContext";
import type { RoundSummary } from "@/features/shell/lib/context-api";
import { Button, IconButton } from "@/features/shell/ui/Button";
import { ArchiveGlyph, EditGlyph, PlusGlyph, RestoreGlyph } from "@/features/shell/ui/Glyph";
import { ErrorState, LoadingState } from "@/features/shell/ui/States";
import { Banner, StatusTag } from "@/features/shell/ui/Tags";
import { ArchiveProjectDialog } from "./ArchiveProject";
import { EditProjectDialog } from "./EditProjectDialog";
import { RoundDialog } from "./RoundDialog";
import { fetchProject, fetchProjectRounds } from "./api";
import "./projects.css";

const ROUND_TONE = { planned: "neutral", ongoing: "info", closed: "neutral", published: "success" } as const;

function Block({ id, title, count, action, children }: { id: string; title: string; count?: number; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="ui-card proj-block" aria-labelledby={id}>
      <div className="proj-block-head">
        <h2 id={id}>
          {title}
          {count !== undefined ? <span className="proj-count">{count}</span> : null}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

/**
 * Project sheet: what is really attached to the project (rounds, KoBo forms, monitoring points, dashboards) and the way
 * to each of them. Counts come from the same APIs as the screens they lead to; nothing is shown that is not linked.
 */
export function ProjectSheet({ projectId }: { projectId: string }) {
  const t = useTranslations("proj");
  const locale = useLocale();
  const router = useRouter();
  const { user } = useSession();
  const { setProjectId } = useProjectContext();
  const [editing, setEditing] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [round, setRound] = useState<RoundSummary | "new" | null>(null);

  const project = useQuery({ queryKey: ["projects", projectId, "record"], queryFn: ({ signal }) => fetchProject(projectId, signal), retry: false });
  const rounds = useQuery({ queryKey: ["projects", projectId, "rounds"], queryFn: ({ signal }) => fetchProjectRounds(projectId, signal), retry: false });
  const forms = useQuery({ queryKey: ["projects", projectId, "forms"], queryFn: ({ signal }) => fetchForms(projectId, signal), retry: false });
  const sites = useQuery({ queryKey: ["projects", projectId, "sites"], queryFn: ({ signal }) => fetchSites(projectId, signal), retry: false });
  const dashboards = useQuery({ queryKey: ["projects", projectId, "dashboards"], queryFn: ({ signal }) => fetchDashboards(projectId, signal), retry: false });

  if (project.isPending) return <LoadingState />;
  if (project.isError) return <ErrorState error={project.error} message={t("sheet.notFound")} onRetry={() => project.refetch()} />;
  const p = project.data;
  const archived = p.status === "archived";
  const canUpdate = can(user, "project:update", p);
  const roundItems = rounds.data?.items ?? [];

  /** Opens a screen of the application on this project, and on one round when given. */
  function go(href: string, roundId?: string) {
    setProjectId(p.id, roundId ?? null);
    router.push(href);
  }

  return (
    <div className="proj">
      <p className="small proj-back">
        <Link href="/projects">{t("sheet.back")}</Link>
      </p>
      <div className="proj-head">
        <div>
          <h1>{p.name}</h1>
          <p className="small proj-sub">
            <StatusTag tone={archived ? "neutral" : "success"}>{t(archived ? "status.archived" : "status.active")}</StatusTag> <span className="proj-code">{p.code}</span>
          </p>
          {p.description ? <p className="proj-description">{p.description}</p> : null}
        </div>
        <div className="proj-actions">
          {!archived ? (
            <Button variant="primary" onClick={() => go("/")}>
              {t("sheet.work")}
            </Button>
          ) : null}
          {canUpdate ? (
            <>
              <Button onClick={() => setEditing(true)}>
                <EditGlyph />
                {t("sheet.edit")}
              </Button>
              <Button onClick={() => setArchiving(true)}>
                {archived ? <RestoreGlyph /> : <ArchiveGlyph />}
                {t(archived ? "sheet.restore" : "sheet.archive")}
              </Button>
            </>
          ) : null}
        </div>
      </div>

      {archived ? <Banner tone="warning">{t("sheet.archivedNote")}</Banner> : null}
      {!archived && rounds.isSuccess && roundItems.length === 0 ? (
        <Banner tone="info">
          {t(canUpdate ? "sheet.nextRound" : "sheet.noRoundYet")}{" "}
          {canUpdate ? (
            <Button size="sm" variant="primary" onClick={() => setRound("new")}>
              <PlusGlyph />
              {t("round.createFirst")}
            </Button>
          ) : null}
        </Banner>
      ) : null}

      <div className="proj-grid">
        <Block
          id="proj-rounds"
          title={t("sheet.rounds")}
          count={rounds.isSuccess ? roundItems.length : undefined}
          action={
            canUpdate && !archived ? (
              <Button size="sm" onClick={() => setRound("new")}>
                <PlusGlyph />
                {t("round.add")}
              </Button>
            ) : null
          }
        >
          {rounds.isPending ? (
            <LoadingState rows={2} />
          ) : rounds.isError ? (
            <ErrorState error={rounds.error} onRetry={() => rounds.refetch()} />
          ) : roundItems.length === 0 ? (
            <p className="small">{t("sheet.noRound")}</p>
          ) : (
            <div className="ui-tablewrap">
              <table className="ui-table">
                <caption className="sr-only">{t("sheet.rounds")}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t("round.label")}</th>
                    <th scope="col">{t("round.dates")}</th>
                    <th scope="col">{t("round.status")}</th>
                    <th scope="col">{t("col.actions")}</th>
                  </tr>
                </thead>
                <tbody>
                  {roundItems.map((r) => (
                    <tr key={r.id}>
                      <th scope="row">{r.label}</th>
                      <td>{r.from && r.to ? formatIsoRange(r.from, r.to, locale) : t("round.undated")}</td>
                      <td>
                        <StatusTag tone={ROUND_TONE[(r.status ?? "planned") as keyof typeof ROUND_TONE] ?? "neutral"}>{t(`round.statuses.${r.status ?? "planned"}`)}</StatusTag>
                      </td>
                      <td>
                        <div className="ui-btngroup">
                          {!archived ? (
                            <Button size="sm" onClick={() => go("/", r.id)} aria-label={t("round.openLabel", { label: r.label })}>
                              {t("round.open")}
                            </Button>
                          ) : null}
                          {canUpdate && !archived ? (
                            <IconButton label={t("round.editLabel", { label: r.label })} onClick={() => setRound(r)}>
                              <EditGlyph size={16} />
                            </IconButton>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Block>

        <Block id="proj-forms" title={t("sheet.forms")} count={forms.isSuccess ? forms.data.length : undefined} action={can(user, "form:map", p) ? <Link href="/admin/forms">{t("sheet.manageForms")}</Link> : null}>
          {forms.isPending ? (
            <LoadingState rows={2} />
          ) : forms.isError ? (
            <ErrorState error={forms.error} onRetry={() => forms.refetch()} />
          ) : forms.data.length === 0 ? (
            <p className="small">{t("sheet.noForm")}</p>
          ) : (
            <ul className="proj-list">
              {forms.data.map((f) => (
                <li key={f.id}>
                  <span>{localized(f.name, locale, f.id)}</span>
                  <span className="small proj-code">
                    {f.id}
                    {f.version ? ` · ${f.version}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Block>

        <Block
          id="proj-sites"
          title={t("sheet.sites")}
          count={sites.isSuccess ? sites.data.length : undefined}
          action={
            !archived ? (
              <Button size="sm" onClick={() => go("/fmp")}>
                {t("sheet.openSites")}
              </Button>
            ) : null
          }
        >
          {sites.isPending ? (
            <LoadingState rows={2} />
          ) : sites.isError ? (
            <ErrorState error={sites.error} onRetry={() => sites.refetch()} />
          ) : sites.data.length === 0 ? (
            <p className="small">{t("sheet.noSite")}</p>
          ) : (
            <ul className="proj-list">
              {sites.data.map((s) => (
                <li key={s.id}>
                  <span>{localized(s.name, locale, s.shortName)}</span>
                </li>
              ))}
            </ul>
          )}
        </Block>

        <Block
          id="proj-outputs"
          title={t("sheet.outputs")}
          action={
            !archived ? (
              <span className="ui-btngroup">
                <Button size="sm" onClick={() => go("/")}>
                  {t("sheet.openDashboard")}
                </Button>
                <Button size="sm" onClick={() => go("/reports")}>
                  {t("sheet.openReports")}
                </Button>
              </span>
            ) : null
          }
        >
          {dashboards.isPending ? (
            <LoadingState rows={2} />
          ) : dashboards.isError ? (
            <ErrorState error={dashboards.error} onRetry={() => dashboards.refetch()} />
          ) : dashboards.data.length === 0 ? (
            <p className="small">{t("sheet.noDashboard")}</p>
          ) : (
            <ul className="proj-list">
              {dashboards.data.map((d) => (
                <li key={d.id}>
                  <span>{d.name}</span>
                </li>
              ))}
            </ul>
          )}
          <p className="small">{t("sheet.reportsNote")}</p>
        </Block>
      </div>

      {editing ? <EditProjectDialog project={p} onClose={() => setEditing(false)} /> : null}
      {archiving ? <ArchiveProjectDialog project={p} onClose={() => setArchiving(false)} /> : null}
      {round ? <RoundDialog projectId={p.id} round={round === "new" ? undefined : round} onClose={() => setRound(null)} /> : null}
    </div>
  );
}
