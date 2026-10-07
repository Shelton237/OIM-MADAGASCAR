"use client";

import { useTranslations } from "next-intl";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { accessibleProjectIds } from "@mdp/shared";
import { useSession } from "@/features/shell/auth/SessionProvider";
import { fetchProjectList } from "@/features/shell/lib/context-api";
import { Button } from "@/features/shell/ui/Button";
import { EmptyState, ErrorState, LoadingState } from "@/features/shell/ui/States";
import { StatusTag } from "@/features/shell/ui/Tags";
import { useToast } from "@/features/shell/ui/Toast";
import { adminErrorMessage } from "../errors";
import { fetchForms, refreshForms, updateForm, type FormRecord } from "./api";

/** Forms discovered on KoBo and their mapping to projects (R-KB-1). Versions archived keep their data (R-KB-4). */
export function FormsPage() {
  const t = useTranslations("adm.forms");
  const te = useTranslations("adm.errors");
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const { user } = useSession();
  const mappable = accessibleProjectIds(user, "form:map");

  const forms = useQuery({ queryKey: ["admin", "forms"], queryFn: ({ signal }) => fetchForms(signal) });
  const projects = useQuery({ queryKey: ["context", "projects"], queryFn: ({ signal }) => fetchProjectList(signal) });
  const options = (projects.data?.items ?? []).filter((p) => mappable === "all" || mappable.includes(p.id));

  const refresh = useMutation({
    mutationFn: refreshForms,
    onSuccess: async (r) => {
      notify(t("refreshed", { count: r.discovered }));
      await queryClient.invalidateQueries({ queryKey: ["admin", "forms"] });
    },
    onError: (e) => notify(adminErrorMessage(te, e), "error"),
  });
  const save = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Parameters<typeof updateForm>[1] }) => updateForm(id, body),
    onSuccess: async () => {
      notify(te("savedLogged"));
      await queryClient.invalidateQueries({ queryKey: ["admin", "forms"] });
    },
    onError: (e) => notify(adminErrorMessage(te, e), "error"),
  });

  const archived = (f: FormRecord) => f.versions.filter((v) => v.state === "archived");

  return (
    <section aria-labelledby="forms-title" className="adm-grid">
      <div className="adm-section-head">
        <h1 id="forms-title">{t("title")}</h1>
        <Button onClick={() => refresh.mutate()} disabled={refresh.isPending}>
          {t("refresh")}
        </Button>
      </div>
      {forms.isPending ? (
        <LoadingState />
      ) : forms.isError ? (
        <ErrorState message={adminErrorMessage(te, forms.error)} onRetry={() => forms.refetch()} />
      ) : forms.data.items.length === 0 ? (
        <EmptyState>{t("empty")}</EmptyState>
      ) : (
        <div className="ui-tablewrap">
          <table className="ui-table">
            <caption className="sr-only">{t("title")}</caption>
            <thead>
              <tr>
                <th scope="col">{t("col.form")}</th>
                <th scope="col">{t("col.versions")}</th>
                <th scope="col" className="hide-narrow">
                  {t("col.submissions")}
                </th>
                <th scope="col">{t("col.project")}</th>
                <th scope="col" className="hide-narrow">
                  {t("col.attachments")}
                </th>
              </tr>
            </thead>
            <tbody>
              {forms.data.items.map((f) => (
                <tr key={f.id}>
                  <td>
                    <strong>{f.name}</strong>
                    <br />
                    <code>{f.assetUid}</code>
                  </td>
                  <td>
                    {f.versions.filter((v) => v.state === "active").map((v) => `v${v.number}`).join(", ") || "—"}
                    {archived(f).length > 0 ? (
                      <div className="tiny">{t("archived", { versions: archived(f).map((v) => `v${v.number}`).join(", ") })}</div>
                    ) : null}
                  </td>
                  <td className="num hide-narrow">{f.submissionCount}</td>
                  <td>
                    <select
                      className="ui-input"
                      aria-label={t("projectFor", { form: f.name })}
                      value={f.projectId ?? ""}
                      disabled={save.isPending}
                      onChange={(e) => save.mutate({ id: f.id, body: { projectId: e.target.value || null } })}
                    >
                      <option value="">{t("unmapped")}</option>
                      {options.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                    {!f.projectId ? <StatusTag tone="warning">{t("toMap")}</StatusTag> : null}
                  </td>
                  <td className="hide-narrow">
                    <select
                      className="ui-input"
                      aria-label={t("attachmentsFor", { form: f.name })}
                      value={f.attachmentsPolicy}
                      onChange={(e) => save.mutate({ id: f.id, body: { attachmentsPolicy: e.target.value as FormRecord["attachmentsPolicy"] } })}
                    >
                      <option value="reference">{t("attachments.reference")}</option>
                      <option value="copy">{t("attachments.copy")}</option>
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
