"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useQueries, useQuery } from "@tanstack/react-query";
import { fetchAudit } from "@/features/admin/api";
import { ActionLabel } from "@/features/admin/audit/AuditPage";
import { useDateTime } from "@/features/admin/common";
import { fetchAlertCounts, fetchSites } from "@/features/dashboards/api/endpoints";
import { useCan, useSession } from "@/features/shell/auth/SessionProvider";
import { canAnyOf } from "@/features/shell/lib/access";
import { useProjectContext } from "@/features/shell/context/ProjectContext";
import { fetchRounds } from "@/features/shell/lib/context-api";
import { Button } from "@/features/shell/ui/Button";
import { OpenGlyph } from "@/features/shell/ui/Glyph";
import { EmptyState, ErrorState, LoadingState } from "@/features/shell/ui/States";
import { StatusTag } from "@/features/shell/ui/Tags";
import { fetchSummary } from "@/features/workflow/api";
import "./home.css";

const ICONS = {
  folder: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  rounds: "M20 11a8 8 0 0 0-14.3-4.9M4 4v4h4M4 13a8 8 0 0 0 14.3 4.9M20 20v-4h-4",
  pin: "M12 21s7-6.1 7-11a7 7 0 1 0-14 0c0 4.9 7 11 7 11zM12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z",
  alert: "M12 4l9 16H3zM12 10v4M12 17v.5",
  list: "M9 6h11M9 12h11M9 18h11M4 6h1M4 12h1M4 18h1",
  bolt: "M13 3L5 14h6l-1 7 8-11h-6z",
  clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2",
  check: "M5 5h14v14H5zM9 12l2 2 4-4",
  map: "M9 4L3 6v14l6-2 6 2 6-2V4l-6 2zM9 4v14M15 6v14",
  data: "M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6",
  chart: "M5 20V10M12 20V4M19 20v-7",
  flows: "M3 17l6-6 4 4 8-8M15 7h6v6",
  arrow: "M5 12h14M13 6l6 6-6 6",
  chevron: "M9 6l6 6-6 6",
} as const;

/** Decorative line icon; the text beside it carries the meaning. */
function Ico({ name, size = 22 }: { name: keyof typeof ICONS; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={ICONS[name]} />
    </svg>
  );
}

/** A figure that could not be read is shown as unknown, never as zero. */
function Figure({ value, pending }: { value: number | null; pending: boolean }) {
  return (
    <b className="home-tile-value" aria-busy={pending || undefined}>
      {pending ? "…" : (value ?? "-")}
    </b>
  );
}

/**
 * Home: the projects the user can work on, what needs attention, and the shortest way to each screen. Every number
 * comes from the API of the screen it leads to; a figure that cannot be read for a project is left out of the total
 * and flagged, and nothing is shown that the user is not allowed to read.
 */
export function HomePage() {
  const t = useTranslations("home");
  const router = useRouter();
  const { user } = useSession();
  const dateTime = useDateTime();
  const { projects, projectsLoading, projectsError, projectsFailure, refetchProjects, projectId } = useProjectContext();
  const canAudit = useCan("audit:read_all");
  // `data:read` is granted per project: the row is shown to whoever holds it on at least one project, as the menu does.
  const canValidate = canAnyOf(user, ["data:read"]);

  const rounds = useQueries({
    queries: projects.map((p) => ({ queryKey: ["home", "rounds", p.id], queryFn: ({ signal }: { signal: AbortSignal }) => fetchRounds(p.id, signal), retry: false })),
  });
  const sites = useQueries({
    queries: projects.map((p) => ({ queryKey: ["home", "sites", p.id], queryFn: ({ signal }: { signal: AbortSignal }) => fetchSites(p.id, signal), retry: false })),
  });
  const alerts = useQueries({
    queries: projects.map((p) => ({ queryKey: ["home", "alerts", p.id], queryFn: ({ signal }: { signal: AbortSignal }) => fetchAlertCounts(p.id, signal), retry: false })),
  });
  const pending = useQuery({
    queryKey: ["home", "pending", projectId],
    queryFn: ({ signal }) => fetchSummary(projectId, signal),
    enabled: canValidate && !projectsLoading && projects.length > 0,
    retry: false,
  });
  const activity = useQuery({ queryKey: ["home", "activity"], queryFn: ({ signal }) => fetchAudit({}, 5, 0, signal), enabled: canAudit, retry: false });

  if (projectsLoading) return <LoadingState />;
  if (projectsError) return <ErrorState error={projectsFailure} onRetry={refetchProjects} />;

  const sum = <T,>(list: { data?: T; isPending: boolean; isError: boolean }[], pick: (d: T) => number) => ({
    value: list.some((q) => q.data !== undefined) ? list.reduce((n, q) => n + (q.data !== undefined ? pick(q.data) : 0), 0) : list.length === 0 ? 0 : null,
    pending: list.some((q) => q.isPending),
    partial: list.some((q) => q.isError),
  });
  const ongoing = sum(rounds, (d) => d.items.filter((r) => r.status === "ongoing").length);
  // A monitoring point shared by several projects is counted once.
  const siteIds = new Set(sites.flatMap((q) => (q.data ?? []).map((site) => site.id)));
  const siteCount = { ...sum(sites, (d) => d.length), ...(sites.some((q) => q.data !== undefined) ? { value: siteIds.size } : {}) };
  const alertCount = sum(alerts, (d) => d.open);
  const partial = ongoing.partial || siteCount.partial || alertCount.partial;
  const lots = (pending.data?.states ?? []).filter((s) => s.state === "under_review" || s.state === "regional_review").reduce((n, s) => n + s.datasets, 0);

  return (
    <div className="home">
      <div className="home-head">
        <h1>{t("title", { name: user.name })}</h1>
        <p className="small">{t("subtitle")}</p>
      </div>

      <ul className="home-tiles">
        <li data-tone="brand">
          <span className="home-tile-ico">
            <Ico name="folder" size={26} />
          </span>
          <span className="home-tile-text">
              <span className="home-tile-label">{t("tiles.projects")}</span>
              <b className="home-tile-value">{projects.length}</b>
          </span>
        </li>
        <li data-tone="success">
          <span className="home-tile-ico">
            <Ico name="rounds" size={26} />
          </span>
          <span className="home-tile-text">
              <span className="home-tile-label">{t("tiles.rounds")}</span>
              <Figure {...ongoing} />
          </span>
        </li>
        <li data-tone="brand">
          <span className="home-tile-ico">
            <Ico name="pin" size={26} />
          </span>
          <span className="home-tile-text">
              <span className="home-tile-label">{t("tiles.sites")}</span>
              <Figure {...siteCount} />
          </span>
        </li>
        <li data-tone="danger">
          <span className="home-tile-ico">
            <Ico name="alert" size={26} />
          </span>
          <span className="home-tile-text">
              <span className="home-tile-label">{t("tiles.alerts")}</span>
              <Figure {...alertCount} />
          </span>
        </li>
      </ul>
      {partial ? (
        <p className="small" role="status">
          {t("partial")}
        </p>
      ) : null}

      <div className="home-grid">
        <section className="ui-card home-block" aria-labelledby="home-projects">
          <div className="home-block-head">
            <h2 id="home-projects">
              <Ico name="folder" />
              {t("projects.title")}
            </h2>
            <Link href="/projects">{t("projects.all")}</Link>
          </div>
          {projects.length === 0 ? (
            <EmptyState>{t("projects.none")}</EmptyState>
          ) : (
            <ul className="home-projects">
              {projects.map((p, i) => {
                const projectRounds = rounds[i]?.data?.items ?? [];
                const current = projectRounds.filter((r) => r.status === "ongoing");
                const projectSites = sites[i]?.data;
                return (
                  <li key={p.id}>
                    <h3>{p.name}</h3>
                    <p className="home-tags">
                      {current.length > 0 ? (
                        current.map((r) => (
                          <StatusTag key={r.id} tone="info">
                            {r.label}
                          </StatusTag>
                        ))
                      ) : rounds[i]?.isSuccess ? (
                        <StatusTag tone="neutral">{t(projectRounds.length === 0 ? "projects.noRound" : "projects.noOngoing")}</StatusTag>
                      ) : null}
                    </p>
                    <p className="small home-project-sites">
                      <Ico name="pin" size={16} />
                      {projectSites ? t("projects.sites", { count: projectSites.length }) : sites[i]?.isError ? t("projects.sitesUnknown") : " "}
                    </p>
                    <Button variant="primary" onClick={() => router.push(`/projects/${p.id}`)}>
                      {t("projects.open")}
                      <OpenGlyph />
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section className="ui-card home-block" aria-labelledby="home-follow">
          <div className="home-block-head">
            <h2 id="home-follow">
              <Ico name="list" />
              {t("follow.title")}
            </h2>
          </div>
          <ul className="home-follow">
            <li>
              <Link href="/">
                <span className="home-row-ico" data-tone="danger">
                  <Ico name="alert" />
                </span>
                <span className="home-row-text">
                  <b>{t("follow.alerts")}</b>
                  <span className="small">{alertCount.value === null ? t("follow.unknown") : t("follow.alertsText", { count: alertCount.value })}</span>
                </span>
                <Ico name="chevron" size={18} />
              </Link>
            </li>
            {canValidate ? (
              <li>
                <Link href="/validation">
                  <span className="home-row-ico" data-tone="brand">
                    <Ico name="check" />
                  </span>
                  <span className="home-row-text">
                    <b>{t("follow.lots")}</b>
                    <span className="small">{pending.isError ? t("follow.unknown") : pending.isPending ? "…" : t("follow.lotsText", { count: lots })}</span>
                  </span>
                  <Ico name="chevron" size={18} />
                </Link>
              </li>
            ) : null}
          </ul>
        </section>

        <section className="ui-card home-block" aria-labelledby="home-quick">
          <div className="home-block-head">
            <h2 id="home-quick">
              <Ico name="bolt" />
              {t("quick.title")}
            </h2>
          </div>
          <ul className="home-quick">
            <li>
              <Link href="/map" data-tone="brand">
                <Ico name="map" />
                <span>{t("quick.map")}</span>
                <Ico name="arrow" size={18} />
              </Link>
            </li>
            <li>
              <Link href="/collection" data-tone="success">
                <Ico name="data" />
                <span>{t("quick.data")}</span>
                <Ico name="arrow" size={18} />
              </Link>
            </li>
            <li>
              <Link href="/reports" data-tone="brand">
                <Ico name="chart" />
                <span>{t("quick.reports")}</span>
                <Ico name="arrow" size={18} />
              </Link>
            </li>
            <li>
              <Link href="/fmp" data-tone="success">
                <Ico name="flows" />
                <span>{t("quick.flows")}</span>
                <Ico name="arrow" size={18} />
              </Link>
            </li>
          </ul>
        </section>

        {canAudit ? (
          <section className="ui-card home-block" aria-labelledby="home-activity">
            <div className="home-block-head">
              <h2 id="home-activity">
              <Ico name="clock" />
              {t("activity.title")}
            </h2>
              <Link href="/admin/audit">{t("activity.all")}</Link>
            </div>
            {activity.isPending ? (
              <LoadingState rows={3} />
            ) : activity.isError ? (
              <ErrorState error={activity.error} onRetry={() => activity.refetch()} />
            ) : activity.data.items.length === 0 ? (
              <p className="small">{t("activity.none")}</p>
            ) : (
              <ul className="home-activity">
                {activity.data.items.map((e) => (
                  <li key={e.id}>
                    <span className="home-row-ico" data-tone="brand">
                      <Ico name="clock" size={18} />
                    </span>
                    <span className="home-row-text">
                      <ActionLabel action={e.action} />
                      {e.actorEmail ? <span className="small"> · {e.actorEmail}</span> : null}
                    </span>
                    <span className="small">{dateTime(e.occurredAt)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        ) : null}
      </div>
    </div>
  );
}
