"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { Button } from "@/features/shell/ui/Button";
import { PlusGlyph } from "@/features/shell/ui/Glyph";
import { AdminHub } from "./AdminHub";
import { useTranslations } from "next-intl";
import { useQuery } from "@tanstack/react-query";
import { recipientLabel, type ThresholdView } from "@mdp/shared";
import { useCan } from "@/features/shell/auth/SessionProvider";
import { useProjectContext } from "@/features/shell/context/ProjectContext";
import { canAnyOf } from "@/features/shell/lib/access";
import { useSession } from "@/features/shell/auth/SessionProvider";
import { ROLE_LABEL_KEY } from "@/features/shell/lib/roles";
import { StatusTag, type Tone } from "@/features/shell/ui/Tags";
import { fetchAudit, fetchProjects, fetchUsers } from "./api";
import { useDateTime } from "./common";
import { fetchMappings, fetchTargets, type ExportTarget } from "./export/api";
import { CONNECTOR_TONE, connectorStatus, fetchConnector, fetchForms, fetchQuarantine, type ConnectorState } from "./kobo/api";
import { fetchThresholds } from "./thresholds/api";
import { CreateProjectDialog } from "./start/CreateProjectDialog";
import { GettingStarted } from "./start/GettingStarted";

const ROWS = 6;

/** One stacked card of the mock-up: title, optional state tag, body and a quiet link to the detailed section. */
function Card({ id, title, tag, note, href, linkLabel, children }: { id: string; title: string; tag?: ReactNode; note?: ReactNode; href?: string; linkLabel?: string; children: ReactNode }) {
  return (
    <section className="adm-card" aria-labelledby={`${id}-title`} id={id}>
      <div className="adm-card-head">
        <h2 id={`${id}-title`}>{title}</h2>
        <div className="adm-card-side">
          {tag}
          {note ? <span className="tiny">{note}</span> : null}
          {href ? (
            <Link href={href} className="adm-card-link">
              {linkLabel}
            </Link>
          ) : null}
        </div>
      </div>
      <div className="adm-card-body">{children}</div>
    </section>
  );
}

function Loading() {
  const tc = useTranslations("common");
  return (
    <p className="small" role="status">
      {tc("loading")}
    </p>
  );
}

function Failed({ onRetry }: { onRetry: () => void }) {
  const t = useTranslations("adm.overview");
  return (
    <p className="small" role="alert">
      {t("loadFailed")}{" "}
      <button type="button" className="adm-card-link" onClick={onRetry}>
        {t("retry")}
      </button>
    </p>
  );
}

function KoboCard() {
  const t = useTranslations("adm.kobo");
  const to = useTranslations("adm.overview");
  const dt = useDateTime();
  const connector = useQuery({ queryKey: ["admin", "kobo", "connector"], queryFn: ({ signal }) => fetchConnector(signal) });
  const forms = useQuery({ queryKey: ["admin", "overview", "forms"], queryFn: ({ signal }) => fetchForms(signal), retry: false });
  const c = connector.data as ConnectorState | undefined;
  const status = c ? connectorStatus(c) : null;
  return (
    <Card
      id="adm-kobo"
      title={t("title")}
      tag={status ? <StatusTag tone={CONNECTOR_TONE[status]}>{t(`status.${status}`)}</StatusTag> : null}
      href="/admin/kobo"
      linkLabel={to("open")}
    >
      {connector.isPending ? (
        <Loading />
      ) : connector.isError || !c ? (
        <Failed onRetry={() => connector.refetch()} />
      ) : status === "unconfigured" ? (
        <p className="small">{t("unconfigured")}</p>
      ) : (
        <dl className="adm-kv2">
          <dt>{t("server")}</dt>
          <dd>{c.baseUrl ? <code>{c.baseUrl}</code> : "-"}</dd>
          <dt>{to("auth")}</dt>
          <dd>
            {c.tokenLast4 ? t("tokenSaved", { last4: c.tokenLast4 }) : t("tokenNone")}
            {c.lastCheckedAt ? <span className="tiny"> {t("lastChecked", { when: dt(c.lastCheckedAt) })}</span> : null}
          </dd>
          <dt>{to("forms")}</dt>
          <dd>
            {forms.data && forms.data.items.length > 0
              ? forms.data.items.map((f) => (
                  <span key={f.id} className="adm-line">
                    {f.name} <code>v{Math.max(0, ...f.versions.map((v) => v.number))}</code>
                  </span>
                ))
              : "-"}
          </dd>
          <dt>{to("read")}</dt>
          <dd>
            <code>GET /api/v2/assets/{"{uid}"}/data/</code>
          </dd>
          <dt>{t("realtime")}</dt>
          <dd>
            <span className={c.restServiceActive ? "adm-ok" : undefined}>{c.restServiceActive ? t("realtimeOn") : t("realtimeOff")}</span>
            {" · "}
            {t("lastSubmission", { when: dt(c.lastSubmissionAt) })}
          </dd>
          <dt>{t("catchUp")}</dt>
          <dd>{t("catchUpValue", { minutes: c.catchUpIntervalMin })}</dd>
        </dl>
      )}
    </Card>
  );
}

function TargetBlock({ target }: { target: ExportTarget }) {
  const t = useTranslations("adm.overview");
  const mappings = useQuery({ queryKey: ["admin", "overview", "mappings", target.id], queryFn: ({ signal }) => fetchMappings(target.id, signal), retry: false });
  const tone: Tone = !target.enabled ? "neutral" : target.liveEnabled ? "success" : "warning";
  const label = !target.enabled ? t("export.disabled") : target.liveEnabled ? t("export.live") : t("export.testPending");
  return (
    <>
      <dt>{target.name}</dt>
      <dd>
        <StatusTag tone={tone}>{label}</StatusTag>
      </dd>
      <dt>{t("export.trigger")}</dt>
      <dd>{t(`export.triggers.${target.trigger}`)}</dd>
      <dt>{t("export.mapped")}</dt>
      <dd>{mappings.data ? t("export.mappedCount", { count: mappings.data.mappings.length }) : "-"}</dd>
    </>
  );
}

function ExportCard() {
  const t = useTranslations("adm.overview");
  const targets = useQuery({ queryKey: ["admin", "overview", "targets"], queryFn: ({ signal }) => fetchTargets(signal), retry: false });
  return (
    <Card id="adm-export" title={t("export.title")} href="/admin/export" linkLabel={t("open")}>
      {targets.isPending ? (
        <Loading />
      ) : targets.isError ? (
        <Failed onRetry={() => targets.refetch()} />
      ) : targets.data.items.length === 0 ? (
        <p className="small">{t("export.none")}</p>
      ) : (
        <dl className="adm-kv2">
          {targets.data.items.map((x) => (
            <TargetBlock key={x.id} target={x} />
          ))}
          <dt>{t("export.content")}</dt>
          <dd>{t("export.contentValue")}</dd>
        </dl>
      )}
    </Card>
  );
}

function GeoCard() {
  const t = useTranslations("adm.overview");
  const quarantine = useQuery({ queryKey: ["admin", "overview", "quarantine"], queryFn: ({ signal }) => fetchQuarantine("all", signal), retry: false });
  const items = quarantine.data?.items ?? [];
  const open = items.filter((i) => i.status === "open").length;
  return (
    <Card
      id="adm-geo"
      title={t("geo.title")}
      tag={quarantine.data ? <StatusTag tone={open > 0 ? "warning" : "success"}>{open > 0 ? t("geo.toResolve", { count: open }) : t("geo.allResolved")}</StatusTag> : null}
      href="/admin/geo"
      linkLabel={t("open")}
    >
      <p className="small adm-intro">{t("geo.intro")}</p>
      {quarantine.isPending ? (
        <Loading />
      ) : quarantine.isError ? (
        <Failed onRetry={() => quarantine.refetch()} />
      ) : items.length === 0 ? (
        <p className="small">{t("geo.none")}</p>
      ) : (
        <div className="ui-tablewrap">
          <table className="ui-table">
            <caption className="sr-only">{t("geo.title")}</caption>
            <thead>
              <tr>
                <th scope="col">{t("geo.label")}</th>
                <th scope="col" className="r">
                  {t("geo.occ")}
                </th>
                <th scope="col">{t("geo.unit")}</th>
                <th scope="col">{t("geo.state")}</th>
              </tr>
            </thead>
            <tbody>
              {items.slice(0, ROWS + 2).map((q) => (
                <tr key={q.id}>
                  <td>
                    <code>{q.label}</code>
                  </td>
                  <td className="r">{q.occurrences}</td>
                  <td>{q.status === "resolved" ? (q.resolvedUnitName ?? "-") : "-"}</td>
                  <td>
                    <StatusTag tone={q.status === "resolved" ? "success" : "warning"}>{q.status === "resolved" ? t("geo.resolved") : t("geo.pending")}</StatusTag>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function RuleText({ rule }: { rule: ThresholdView["rule"] }) {
  const t = useTranslations("adm.thr");
  return <>{rule.type === "absolute" ? t("type.absolute", { value: rule.value, days: rule.windowDays }) : t("type.relative", { percent: rule.percent, days: rule.days })}</>;
}

function ThresholdsCard() {
  const t = useTranslations("adm.overview");
  const { projectId } = useProjectContext();
  const thresholds = useQuery({
    queryKey: ["admin", "thresholds", projectId],
    queryFn: ({ signal }) => fetchThresholds(projectId as string, signal),
    enabled: Boolean(projectId),
    retry: false,
  });
  const items = thresholds.data?.items ?? [];
  return (
    <Card id="adm-thresholds" title={t("thr.title")} href="/admin/thresholds" linkLabel={t("open")}>
      {!projectId ? (
        <p className="small">{t("thr.needProject")}</p>
      ) : thresholds.isPending ? (
        <Loading />
      ) : thresholds.isError ? (
        <Failed onRetry={() => thresholds.refetch()} />
      ) : items.length === 0 ? (
        <p className="small">{t("thr.none")}</p>
      ) : (
        <div className="ui-tablewrap">
          <table className="ui-table">
            <caption className="sr-only">{t("thr.title")}</caption>
            <thead>
              <tr>
                <th scope="col">{t("thr.indicator")}</th>
                <th scope="col">{t("thr.rule")}</th>
                <th scope="col">{t("thr.recipients")}</th>
                <th scope="col">{t("thr.channel")}</th>
              </tr>
            </thead>
            <tbody>
              {items.slice(0, ROWS).map((th) => (
                <tr key={th.id}>
                  <td>{th.name}</td>
                  <td>
                    <RuleText rule={th.rule} />
                  </td>
                  <td>{th.recipients.map((r) => recipientLabel(r)).join(", ") || "-"}</td>
                  <td>{t("thr.email")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="small adm-foot">{t("thr.foot")}</p>
    </Card>
  );
}

/**
 * Projects of the instance and the way to add one. The getting-started checklist only offers "create a project" while
 * none exists; this card keeps the action reachable afterwards (a second programme, a new disease).
 */
export function ProjectsCard() {
  const t = useTranslations("adm.overview");
  const [creating, setCreating] = useState(false);
  const projects = useQuery({ queryKey: ["admin", "overview", "projects"], queryFn: ({ signal }) => fetchProjects(signal), retry: false });
  const items = projects.data?.items ?? [];
  return (
    <Card id="adm-projects" title={t("projects.title")} note={projects.data ? t("projects.count", { count: items.length }) : null} href="/projects" linkLabel={t("open")}>
      <p className="small adm-intro">{t("projects.intro")}</p>
      {projects.isPending ? (
        <Loading />
      ) : projects.isError ? (
        <Failed onRetry={() => projects.refetch()} />
      ) : items.length === 0 ? (
        <p className="small">{t("projects.none")}</p>
      ) : (
        <div className="ui-tablewrap">
          <table className="ui-table">
            <caption className="sr-only">{t("projects.title")}</caption>
            <thead>
              <tr>
                <th scope="col">{t("projects.name")}</th>
                <th scope="col">{t("projects.code")}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((p) => (
                <tr key={p.id}>
                  <td>
                    <Link href={`/projects/${p.id}`}>{p.name}</Link>
                  </td>
                  <td>
                    <code>{p.code}</code>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p>
        <Button variant="primary" onClick={() => setCreating(true)}>
          <PlusGlyph />
          {t("projects.create")}
        </Button>
      </p>
      {creating ? <CreateProjectDialog onClose={() => setCreating(false)} /> : null}
    </Card>
  );
}

function UsersCard() {
  const t = useTranslations("adm.overview");
  const tr = useTranslations("adm.role");
  const dt = useDateTime();
  const users = useQuery({ queryKey: ["admin", "overview", "users"], queryFn: ({ signal }) => fetchUsers({ limit: ROWS, offset: 0 }, signal), retry: false });
  const projects = useQuery({ queryKey: ["admin", "overview", "projects"], queryFn: ({ signal }) => fetchProjects(signal), retry: false });
  const projectName = (id: string | null) => (id === null ? t("users.all") : (projects.data?.items.find((p) => p.id === id)?.name ?? "-"));
  return (
    <Card id="adm-users" title={t("users.title")} href="/admin/users" linkLabel={t("open")}>
      {users.isPending ? (
        <Loading />
      ) : users.isError ? (
        <Failed onRetry={() => users.refetch()} />
      ) : (
        <div className="ui-tablewrap">
          <table className="ui-table">
            <caption className="sr-only">{t("users.title")}</caption>
            <thead>
              <tr>
                <th scope="col">{t("users.user")}</th>
                <th scope="col">{t("users.role")}</th>
                <th scope="col">{t("users.projects")}</th>
                <th scope="col">{t("users.lastLogin")}</th>
              </tr>
            </thead>
            <tbody>
              {users.data.items.map((u) => (
                <tr key={u.id}>
                  <td>{u.name}</td>
                  <td>{Array.from(new Set(u.memberships.map((m) => tr(ROLE_LABEL_KEY[m.role])))).join(", ") || "-"}</td>
                  <td>{Array.from(new Set(u.memberships.map((m) => projectName(m.projectId)))).join(", ") || "-"}</td>
                  <td>{u.lastLoginAt ? dt(u.lastLoginAt) : "-"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function AuditCard() {
  const t = useTranslations("adm.overview");
  const dt = useDateTime();
  const audit = useQuery({ queryKey: ["admin", "overview", "audit"], queryFn: ({ signal }) => fetchAudit({}, ROWS, 0, signal), retry: false });
  return (
    <Card id="adm-audit" title={t("audit.title")} note={t("audit.note")} href="/admin/audit" linkLabel={t("open")}>
      {audit.isPending ? (
        <Loading />
      ) : audit.isError ? (
        <Failed onRetry={() => audit.refetch()} />
      ) : audit.data.items.length === 0 ? (
        <p className="small">{t("audit.none")}</p>
      ) : (
        <ul className="adm-audit">
          {audit.data.items.map((e) => (
            <li key={e.id}>
              <time dateTime={e.occurredAt}>{dt(e.occurredAt)}</time>
              <span>
                {e.actorEmail ?? "-"} · <code>{e.action}</code> · {e.entityType}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/**
 * Administration overview (mock-up screen "Administration"): the getting-started checklist while the instance is
 * not fully set up, then one card per area, showing the real state. Each card is
 * drawn only for users holding the right; the detailed sections stay reachable through the tabs and the card links.
 */
export function AdminOverview() {
  const t = useTranslations("adm");
  const { user } = useSession();
  const kobo = useCan("connector:manage");
  const geo = canAnyOf(user, ["connector:manage", "form:map"]);
  const thresholds = canAnyOf(user, ["threshold:manage"]);
  const users = useCan("user:manage");
  const projects = useCan("project:create");
  const audit = useCan("audit:read_all");
  return (
    <div className="adm-stack">
      <h1 className="sr-only">{t("title")}</h1>
      <AdminHub />
      <h2 className="adm-status-title">{t("hub.status")}</h2>
      <GettingStarted />
      <div className="adm-grid2">
        {kobo ? <KoboCard /> : null}
        {kobo ? <ExportCard /> : null}
      </div>
      <div className="adm-grid2">
        {geo ? <GeoCard /> : null}
        {thresholds ? <ThresholdsCard /> : null}
      </div>
      {projects ? <ProjectsCard /> : null}
      <div className="adm-grid2">
        {users ? <UsersCard /> : null}
        {audit ? <AuditCard /> : null}
      </div>
    </div>
  );
}
