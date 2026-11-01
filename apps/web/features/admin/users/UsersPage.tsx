"use client";

import { useEffect, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSession, useCan } from "@/features/shell/auth/SessionProvider";
import { ROLE_LABEL_KEY } from "@/features/shell/lib/roles";
import { Button } from "@/features/shell/ui/Button";
import { ConfirmDialog } from "@/features/shell/ui/ConfirmDialog";
import { SelectField, TextField } from "@/features/shell/ui/Fields";
import { EmptyState, ErrorState, LoadingState } from "@/features/shell/ui/States";
import { StatusTag } from "@/features/shell/ui/Tags";
import { useToast } from "@/features/shell/ui/Toast";
import { fetchProjects, fetchUsers, resetMfa, resetPassword, updateUser, type UserRecord } from "../api";
import { adminErrorMessage } from "../errors";
import { MembershipsDialog } from "./MembershipsDialog";
import { SecretDialog } from "./SecretDialog";
import { UserFormDialog } from "./UserFormDialog";

const PAGE_SIZE = 50;

type Pending =
  | { kind: "disable"; user: UserRecord }
  | { kind: "reset"; user: UserRecord }
  | { kind: "resetMfa"; user: UserRecord }
  | null;

export function UsersPage() {
  const t = useTranslations("adm.users");
  const te = useTranslations("adm.errors");
  const tr = useTranslations("adm.role");
  const tc = useTranslations("common");
  const format = useFormatter();
  const { notify } = useToast();
  const { user: me } = useSession();
  const canManage = useCan("user:manage");
  const queryClient = useQueryClient();

  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<"" | "active" | "disabled">("");
  const [projectId, setProjectId] = useState("");
  const [offset, setOffset] = useState(0);

  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<UserRecord | null>(null);
  const [membershipsFor, setMembershipsFor] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending>(null);
  const [pendingError, setPendingError] = useState<string | null>(null);
  const [secret, setSecret] = useState<{ title: string; email: string; password: string } | null>(null);

  // Debounce the search box so the API is not called on every keystroke.
  useEffect(() => {
    const id = window.setTimeout(() => {
      setQ(search.trim());
      setOffset(0);
    }, 300);
    return () => window.clearTimeout(id);
  }, [search]);

  const users = useQuery({
    queryKey: ["users", { q, status, projectId, offset }],
    queryFn: ({ signal }) => fetchUsers({ q: q || undefined, status, projectId: projectId || undefined, limit: PAGE_SIZE, offset }, signal),
    placeholderData: keepPreviousData,
    enabled: canManage,
  });
  const projects = useQuery({ queryKey: ["projects"], queryFn: ({ signal }) => fetchProjects(signal), enabled: canManage });
  const projectList = projects.data?.items ?? [];

  const projectLabel = (id: string | null) => {
    if (!id) return null;
    return projectList.find((p) => p.id === id)?.code ?? id;
  };

  const setStatusMutation = useMutation({
    mutationFn: ({ user, next }: { user: UserRecord; next: "active" | "disabled" }) => updateUser(user.id, { status: next }),
    onSuccess: async (_data, vars) => {
      setPending(null);
      setPendingError(null);
      notify(vars.next === "disabled" ? t("toast.disabled") : t("toast.enabled"));
      await queryClient.invalidateQueries({ queryKey: ["users"] });
    },
    onError: (error) => {
      const message = adminErrorMessage(te, error);
      if (pending) setPendingError(message);
      else notify(message, "error");
    },
  });

  const resetMutation = useMutation({
    mutationFn: (user: UserRecord) => resetPassword(user.id),
    onSuccess: async (data, user) => {
      setPending(null);
      setPendingError(null);
      if (data.generatedPassword) setSecret({ title: t("secret.resetTitle"), email: user.email, password: data.generatedPassword });
      else notify(t("toast.reset"));
      await queryClient.invalidateQueries({ queryKey: ["users"] });
    },
    onError: (error) => setPendingError(adminErrorMessage(te, error)),
  });

  const resetMfaMutation = useMutation({
    mutationFn: (user: UserRecord) => resetMfa(user.id),
    onSuccess: async () => {
      setPending(null);
      setPendingError(null);
      notify(t("toast.mfaReset"));
      await queryClient.invalidateQueries({ queryKey: ["users"] });
    },
    onError: (error) => setPendingError(adminErrorMessage(te, error)),
  });

  if (!canManage) return <ErrorState message={tc("forbidden")} />;

  const items = users.data?.items ?? [];
  const total = users.data?.total ?? 0;
  const membershipsUser = membershipsFor ? items.find((u) => u.id === membershipsFor) : undefined;
  const filtered = Boolean(q || status || projectId);

  const fmtDate = (value: string | null) =>
    value ? format.dateTime(new Date(value), { dateStyle: "medium", timeStyle: "short" }) : t("never");

  function roleSummary(u: UserRecord) {
    if (u.memberships.length === 0) return <span className="small">{t("noRole")}</span>;
    return (
      <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {u.memberships.map((m) => (
          <li key={m.id}>
            {tr(ROLE_LABEL_KEY[m.role])}
            {m.projectId ? <span className="small"> · {projectLabel(m.projectId)}</span> : null}
          </li>
        ))}
      </ul>
    );
  }

  return (
    <section aria-labelledby="users-title">
      <div className="adm-toolbar" style={{ justifyContent: "space-between" }}>
        <h1 id="users-title" style={{ margin: 0 }}>
          {t("title")}
        </h1>
        <Button variant="primary" onClick={() => setCreating(true)}>
          {t("create")}
        </Button>
      </div>

      <form className="adm-toolbar" role="search" aria-label={t("filters.label")} onSubmit={(e) => e.preventDefault()}>
        <TextField
          label={t("filters.search")}
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t("filters.searchPlaceholder")}
        />
        <SelectField
          label={t("filters.status")}
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as typeof status);
            setOffset(0);
          }}
        >
          <option value="">{t("filters.all")}</option>
          <option value="active">{t("status.active")}</option>
          <option value="disabled">{t("status.disabled")}</option>
        </SelectField>
        <SelectField
          label={t("filters.project")}
          value={projectId}
          onChange={(e) => {
            setProjectId(e.target.value);
            setOffset(0);
          }}
        >
          <option value="">{t("filters.allProjects")}</option>
          {projectList.map((p) => (
            <option key={p.id} value={p.id}>
              {p.code} · {p.name}
            </option>
          ))}
        </SelectField>
      </form>

      {users.isPending ? (
        <LoadingState />
      ) : users.isError ? (
        <ErrorState message={adminErrorMessage(te, users.error)} error={users.error} onRetry={() => users.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState
          action={
            filtered ? (
              <Button
                onClick={() => {
                  setSearch("");
                  setQ("");
                  setStatus("");
                  setProjectId("");
                  setOffset(0);
                }}
              >
                {tc("reset")}
              </Button>
            ) : (
              <Button variant="primary" onClick={() => setCreating(true)}>
                {t("create")}
              </Button>
            )
          }
        >
          {filtered ? t("emptyFiltered") : t("empty")}
        </EmptyState>
      ) : (
        <>
          <div className="ui-tablewrap" aria-busy={users.isFetching}>
            <table className="ui-table">
              <caption className="sr-only">{t("caption", { count: total })}</caption>
              <thead>
                <tr>
                  <th scope="col">{t("col.user")}</th>
                  <th scope="col">{t("col.roles")}</th>
                  <th scope="col" className="hide-narrow">
                    {t("col.lastLogin")}
                  </th>
                  <th scope="col" className="hide-narrow">
                    {t("col.mfa")}
                  </th>
                  <th scope="col">{t("col.status")}</th>
                  <th scope="col">
                    <span className="sr-only">{t("col.actions")}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((u) => {
                  const isSelf = u.id === me.id;
                  const locked = u.lockedUntil !== null && new Date(u.lockedUntil).getTime() > Date.now();
                  return (
                    <tr key={u.id}>
                      <td>
                        <strong>{u.name}</strong>
                        <br />
                        <span className="small">{u.email}</span>
                      </td>
                      <td>{roleSummary(u)}</td>
                      <td className="hide-narrow">{fmtDate(u.lastLoginAt)}</td>
                      <td className="hide-narrow">
                        {u.mfaEnabled ? (
                          <StatusTag tone="success">{t("mfa.on")}</StatusTag>
                        ) : u.mfaGraceStartedAt ? (
                          <StatusTag tone="warning">{t("mfa.pending")}</StatusTag>
                        ) : (
                          <StatusTag tone="neutral">{t("mfa.off")}</StatusTag>
                        )}
                      </td>
                      <td>
                        <StatusTag tone={u.status === "active" ? "success" : "neutral"}>{t(`status.${u.status}`)}</StatusTag>
                        {locked ? (
                          <>
                            {" "}
                            <StatusTag tone="warning">{t("status.locked")}</StatusTag>
                          </>
                        ) : null}
                        {u.mustChangePassword ? (
                          <div className="tiny">{t("mustChangePending")}</div>
                        ) : null}
                      </td>
                      <td>
                        <div className="actions">
                          <Button size="sm" aria-label={t("actions.edit", { name: u.name })} onClick={() => setEditing(u)}>
                            {t("actions.editShort")}
                          </Button>
                          <Button size="sm" aria-label={t("actions.memberships", { name: u.name })} onClick={() => setMembershipsFor(u.id)}>
                            {t("actions.membershipsShort")}
                          </Button>
                          <Button
                            size="sm"
                            aria-label={t("actions.reset", { name: u.name })}
                            onClick={() => {
                              setPendingError(null);
                              setPending({ kind: "reset", user: u });
                            }}
                          >
                            {t("actions.resetShort")}
                          </Button>
                          {u.mfaEnabled ? (
                            <Button
                              size="sm"
                              aria-label={t("actions.resetMfa", { name: u.name })}
                              onClick={() => {
                                setPendingError(null);
                                setPending({ kind: "resetMfa", user: u });
                              }}
                            >
                              {t("actions.resetMfaShort")}
                            </Button>
                          ) : null}
                          {u.status === "active" ? (
                            <Button
                              size="sm"
                              variant="danger"
                              disabled={isSelf}
                              aria-describedby={isSelf ? `self-${u.id}` : undefined}
                              aria-label={t("actions.disable", { name: u.name })}
                              onClick={() => {
                                setPendingError(null);
                                setPending({ kind: "disable", user: u });
                              }}
                            >
                              {t("actions.disableShort")}
                            </Button>
                          ) : (
                            <Button
                              size="sm"
                              aria-label={t("actions.enable", { name: u.name })}
                              disabled={setStatusMutation.isPending}
                              onClick={() => setStatusMutation.mutate({ user: u, next: "active" })}
                            >
                              {t("actions.enableShort")}
                            </Button>
                          )}
                        </div>
                        {isSelf ? (
                          <span id={`self-${u.id}`} className="tiny">
                            {t("selfDisable")}
                          </span>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <nav className="adm-pager" aria-label={t("pagination.label")}>
            <span className="small" aria-live="polite">
              {t("pagination.range", { from: offset + 1, to: offset + items.length, total })}
            </span>
            <Button size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>
              {t("pagination.previous")}
            </Button>
            <Button size="sm" disabled={offset + items.length >= total} onClick={() => setOffset(offset + PAGE_SIZE)}>
              {t("pagination.next")}
            </Button>
          </nav>
        </>
      )}

      {creating ? (
        <UserFormDialog
          onClose={() => setCreating(false)}
          onSaved={async (result) => {
            setCreating(false);
            await queryClient.invalidateQueries({ queryKey: ["users"] });
            if (result.generatedPassword) {
              setSecret({ title: t("secret.createTitle"), email: result.user.email, password: result.generatedPassword });
            } else {
              notify(t("toast.created"));
            }
          }}
        />
      ) : null}

      {editing ? (
        <UserFormDialog
          user={editing}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            notify(t("toast.updated"));
            await queryClient.invalidateQueries({ queryKey: ["users"] });
          }}
        />
      ) : null}

      {membershipsUser ? (
        <MembershipsDialog user={membershipsUser} projects={projectList} onClose={() => setMembershipsFor(null)} />
      ) : null}

      {pending?.kind === "disable" ? (
        <ConfirmDialog
          title={t("confirm.disableTitle")}
          confirmLabel={t("actions.disableShort")}
          danger
          busy={setStatusMutation.isPending}
          error={pendingError}
          onCancel={() => setPending(null)}
          onConfirm={() => setStatusMutation.mutate({ user: pending.user, next: "disabled" })}
        >
          {t("confirm.disable", { name: pending.user.name })}
        </ConfirmDialog>
      ) : null}

      {pending?.kind === "reset" ? (
        <ConfirmDialog
          title={t("confirm.resetTitle")}
          confirmLabel={t("actions.resetShort")}
          busy={resetMutation.isPending}
          error={pendingError}
          onCancel={() => setPending(null)}
          onConfirm={() => resetMutation.mutate(pending.user)}
        >
          {t("confirm.reset", { name: pending.user.name })}
        </ConfirmDialog>
      ) : null}

      {pending?.kind === "resetMfa" ? (
        <ConfirmDialog
          title={t("confirm.resetMfaTitle")}
          confirmLabel={t("actions.resetMfaShort")}
          danger
          busy={resetMfaMutation.isPending}
          error={pendingError}
          onCancel={() => setPending(null)}
          onConfirm={() => resetMfaMutation.mutate(pending.user)}
        >
          {t("confirm.resetMfa", { name: pending.user.name })}
        </ConfirmDialog>
      ) : null}

      {secret ? <SecretDialog {...secret} onClose={() => setSecret(null)} /> : null}
    </section>
  );
}
