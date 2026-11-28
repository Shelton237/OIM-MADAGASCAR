"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { useQuery } from "@tanstack/react-query";
import { can } from "@mdp/shared";
import { CreateProjectDialog } from "@/features/admin/start/CreateProjectDialog";
import { fetchProjects } from "@/features/admin/api";
import { useCan, useSession } from "@/features/shell/auth/SessionProvider";
import { Button, IconButton } from "@/features/shell/ui/Button";
import { CheckField } from "@/features/shell/ui/Fields";
import { ArchiveGlyph, EditGlyph, OpenGlyph, PlusGlyph, RestoreGlyph } from "@/features/shell/ui/Glyph";
import { EmptyState, ErrorState, LoadingState } from "@/features/shell/ui/States";
import { StatusTag } from "@/features/shell/ui/Tags";
import { ArchiveProjectDialog } from "./ArchiveProject";
import { EditProjectDialog } from "./EditProjectDialog";
import type { ProjectRecord } from "./api";
import "./projects.css";

/**
 * Starting point of the application: the projects the user can read, each leading to its sheet (rounds, forms, data,
 * dashboards, reports). A project is archived, never deleted.
 */
export function ProjectsPage() {
  const t = useTranslations("proj");
  const router = useRouter();
  const { user } = useSession();
  const canCreate = useCan("project:create");
  const [showArchived, setShowArchived] = useState(false);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<ProjectRecord | null>(null);
  const [archiving, setArchiving] = useState<ProjectRecord | null>(null);
  const projects = useQuery({ queryKey: ["projects", "list"], queryFn: ({ signal }) => fetchProjects(signal), retry: false });
  const all = projects.data?.items ?? [];
  const active = all.filter((p) => p.status !== "archived");
  const archived = all.filter((p) => p.status === "archived");
  const shown = showArchived ? all : active;

  return (
    <section aria-labelledby="proj-title" className="proj">
      <div className="proj-head">
        <div>
          <h1 id="proj-title">{t("title")}</h1>
          <p className="small proj-sub">{t("subtitle")}</p>
        </div>
        {canCreate ? (
          <Button variant="primary" onClick={() => setCreating(true)}>
            <PlusGlyph />
            {t("create")}
          </Button>
        ) : null}
      </div>

      {projects.isPending ? (
        <LoadingState />
      ) : projects.isError ? (
        <ErrorState error={projects.error} onRetry={() => projects.refetch()} />
      ) : (
        <>
          <dl className="proj-tiles">
            <div>
              <dt>{t("tiles.active")}</dt>
              <dd>{active.length}</dd>
            </div>
            <div>
              <dt>{t("tiles.archived")}</dt>
              <dd>{archived.length}</dd>
            </div>
          </dl>
          {archived.length > 0 ? <CheckField label={t("showArchived")} checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> : null}
          {shown.length === 0 ? (
            <EmptyState>{t(canCreate ? "emptyCreate" : "empty")}</EmptyState>
          ) : (
            <div className="ui-card ui-tablewrap">
              <table className="ui-table">
                <caption className="sr-only">{t("title")}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t("col.name")}</th>
                    <th scope="col">{t("col.description")}</th>
                    <th scope="col">{t("col.status")}</th>
                    <th scope="col">{t("col.actions")}</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((p) => {
                    const canUpdate = can(user, "project:update", p);
                    return (
                      <tr key={p.id}>
                        <th scope="row">
                          <Link href={`/projects/${p.id}`} className="proj-name">
                            {p.name}
                          </Link>
                          <span className="small proj-code">{p.code}</span>
                        </th>
                        <td className="proj-desc">{p.description ?? "-"}</td>
                        <td>
                          <StatusTag tone={p.status === "archived" ? "neutral" : "success"}>{t(p.status === "archived" ? "status.archived" : "status.active")}</StatusTag>
                        </td>
                        <td>
                          <div className="ui-btngroup">
                            <IconButton label={t("actions.open", { name: p.name })} onClick={() => router.push(`/projects/${p.id}`)}>
                              <OpenGlyph size={16} />
                            </IconButton>
                            {canUpdate ? (
                              <>
                                <IconButton label={t("actions.edit", { name: p.name })} onClick={() => setEditing(p)}>
                                  <EditGlyph size={16} />
                                </IconButton>
                                <IconButton label={t(p.status === "archived" ? "actions.restore" : "actions.archive", { name: p.name })} onClick={() => setArchiving(p)}>
                                  {p.status === "archived" ? <RestoreGlyph size={16} /> : <ArchiveGlyph size={16} />}
                                </IconButton>
                              </>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
      {creating ? <CreateProjectDialog onClose={() => setCreating(false)} onCreated={(p) => router.push(`/projects/${p.id}`)} /> : null}
      {editing ? <EditProjectDialog project={editing} onClose={() => setEditing(null)} /> : null}
      {archiving ? <ArchiveProjectDialog project={archiving} onClose={() => setArchiving(null)} /> : null}
    </section>
  );
}
