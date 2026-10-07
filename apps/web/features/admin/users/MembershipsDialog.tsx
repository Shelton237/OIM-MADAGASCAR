"use client";

import { useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { PROJECT_ROLES, ROLES, can, type Role } from "@mdp/shared";
import { useSession } from "@/features/shell/auth/SessionProvider";
import { ROLE_LABEL_KEY } from "@/features/shell/lib/roles";
import { Button } from "@/features/shell/ui/Button";
import { ConfirmDialog } from "@/features/shell/ui/ConfirmDialog";
import { Dialog } from "@/features/shell/ui/Dialog";
import { FormError, SelectField } from "@/features/shell/ui/Fields";
import { EmptyState } from "@/features/shell/ui/States";
import { grantMembership, revokeMembership, type MembershipRecord, type ProjectRecord, type UserRecord } from "../api";
import { adminErrorMessage } from "../errors";

export interface MembershipsDialogProps {
  user: UserRecord;
  projects: ProjectRecord[];
  onClose: () => void;
}

/**
 * Grants and revocations. Rights are additive and per project (R-AC-1, R-AC-2); the administrator role is platform-wide.
 * The interface hides what the actor cannot do, but the API refuses it anyway.
 */
export function MembershipsDialog({ user, projects, onClose }: MembershipsDialogProps) {
  const t = useTranslations("adm.users.memberships");
  const tr = useTranslations("adm.role");
  const te = useTranslations("adm.errors");
  const { user: me } = useSession();
  const queryClient = useQueryClient();
  const canManage = can(me, "user:manage");

  const [role, setRole] = useState<Role>("country_analyst");
  const [projectId, setProjectId] = useState("");
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [toRevoke, setToRevoke] = useState<MembershipRecord | null>(null);
  const [revokeError, setRevokeError] = useState<string | null>(null);

  const projectName = (id: string | null) => {
    if (!id) return t("platformWide");
    const p = projects.find((x) => x.id === id);
    return p ? `${p.code} · ${p.name}` : id;
  };

  const grant = useMutation({
    mutationFn: () => grantMembership(user.id, role === "administrator" ? { role } : { role, projectId }),
    onSuccess: async () => {
      setFormError(null);
      setProjectId("");
      await queryClient.invalidateQueries({ queryKey: ["users"] });
    },
    onError: (error) => setFormError(adminErrorMessage(te, error)),
  });

  const revoke = useMutation({
    mutationFn: (id: string) => revokeMembership(id),
    onSuccess: async () => {
      setToRevoke(null);
      setRevokeError(null);
      await queryClient.invalidateQueries({ queryKey: ["users"] });
    },
    onError: (error) => setRevokeError(adminErrorMessage(te, error)),
  });

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    setFormError(null);
    if (role !== "administrator" && !projectId) {
      setFieldError(t("errors.projectRequired"));
      return;
    }
    setFieldError(null);
    grant.mutate();
  }

  return (
    <>
      <Dialog title={t("title", { name: user.name })} onClose={onClose}>
        {user.memberships.length === 0 ? (
          <EmptyState>{t("none")}</EmptyState>
        ) : (
          <div className="ui-tablewrap">
            <table className="ui-table">
              <caption className="sr-only">{t("caption", { name: user.name })}</caption>
              <thead>
                <tr>
                  <th scope="col">{t("role")}</th>
                  <th scope="col">{t("project")}</th>
                  <th scope="col">
                    <span className="sr-only">{t("actions")}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {user.memberships.map((m) => {
                  const ownAdmin = m.role === "administrator" && m.userId === me.id;
                  return (
                    <tr key={m.id}>
                      <td>{tr(ROLE_LABEL_KEY[m.role])}</td>
                      <td>{projectName(m.projectId)}</td>
                      <td>
                        {canManage ? (
                          <>
                            <Button
                              size="sm"
                              variant="danger"
                              disabled={ownAdmin}
                              aria-describedby={ownAdmin ? `own-admin-${m.id}` : undefined}
                              aria-label={t("revokeLabel", { role: tr(ROLE_LABEL_KEY[m.role]), project: projectName(m.projectId) })}
                              onClick={() => {
                                setRevokeError(null);
                                setToRevoke(m);
                              }}
                            >
                              {t("revoke")}
                            </Button>
                            {ownAdmin ? (
                              <span id={`own-admin-${m.id}`} className="tiny" style={{ display: "block" }}>
                                {t("ownAdmin")}
                              </span>
                            ) : null}
                          </>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {canManage ? (
          <form onSubmit={onSubmit} noValidate style={{ marginTop: 16 }} aria-label={t("grantTitle")}>
            <h3>{t("grantTitle")}</h3>
            {formError ? <FormError>{formError}</FormError> : null}
            <SelectField label={t("role")} value={role} onChange={(e) => setRole(e.target.value as Role)}>
              {ROLES.map((r) => (
                <option key={r} value={r}>
                  {tr(ROLE_LABEL_KEY[r])}
                </option>
              ))}
            </SelectField>
            {(PROJECT_ROLES as readonly string[]).includes(role) ? (
              <SelectField label={t("project")} value={projectId} onChange={(e) => setProjectId(e.target.value)} error={fieldError}>
                <option value="">{t("chooseProject")}</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} · {p.name}
                  </option>
                ))}
              </SelectField>
            ) : (
              <p className="small">{t("adminNote")}</p>
            )}
            <Button type="submit" variant="primary" disabled={grant.isPending}>
              {t("grant")}
            </Button>
          </form>
        ) : null}
      </Dialog>

      {toRevoke ? (
        <ConfirmDialog
          title={t("confirmRevokeTitle")}
          confirmLabel={t("revoke")}
          danger
          busy={revoke.isPending}
          error={revokeError}
          onCancel={() => setToRevoke(null)}
          onConfirm={() => revoke.mutate(toRevoke.id)}
        >
          {t("confirmRevoke", { role: tr(ROLE_LABEL_KEY[toRevoke.role]), project: projectName(toRevoke.projectId), name: user.name })}
        </ConfirmDialog>
      ) : null}
    </>
  );
}
