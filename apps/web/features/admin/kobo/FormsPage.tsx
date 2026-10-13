"use client";

import { Fragment, useState } from "react";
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
import { fetchForms, refreshForms, updateForm, type FormRecord, type FormUpdate } from "./api";
import { FormPanel } from "./FormPanel";
import "./kobo.css";

const COLUMNS = 6;

/**
 * Forms discovered on KoBo, their mapping to projects (R-KB-1) and, per form, the actions and field mapping.
 * Versions archived keep their data (R-KB-4).
 */
export function FormsPage() {
  const t = useTranslations("adm.forms");
  const te = useTranslations("adm.errors");
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const { user } = useSession();
  const mappable = accessibleProjectIds(user, "form:map");
  const [openId, setOpenId] = useState<string | null>(null);

  const forms = useQuery({ queryKey: ["admin", "forms"], queryFn: ({ signal }) => fetchForms(signal) });
  const projects = useQuery({ queryKey: ["context", "projects"], queryFn: ({ signal }) => fetchProjectList(signal) });
  const options = (projects.data?.items ?? []).filter((p) => mappable === "all" || mappable.includes(p.id));

  const refresh = useMutation({
    mutationFn: refreshForms,
    onSuccess: async (r) => {
      notify(t("refreshed", { count: r.total }));
      await queryClient.invalidateQueries({ queryKey: ["admin", "forms"] });
    },
    onError: (e) => notify(adminErrorMessage(te, e), "error"),
  });
  const save = useMutation({
    mutationFn: ({ id, body }: { id: string; body: FormUpdate }) => updateForm(id, body),
    onSuccess: async () => {
      notify(te("savedLogged"));
      await queryClient.invalidateQueries({ queryKey: ["admin", "forms"] });
    },
    onError: (e) => notify(adminErrorMessage(te, e), "error"),
  });

  const archived = (f: FormRecord) => f.versions.filter((v) => v.status === "archived");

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
                <th scope="col">{t("col.actions")}</th>
              </tr>
            </thead>
            <tbody>
              {forms.data.items.map((f) => {
                const open = openId === f.id;
                return (
                  <Fragment key={f.id}>
                    <tr>
                      <td>
                        <strong>{f.name}</strong>
                        <br />
                        <code>{f.assetUid}</code>
                      </td>
                      <td>
                        {f.versions.filter((v) => v.status === "active").map((v) => `v${v.number}`).join(", ") || "-"}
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
                          aria-describedby={`attachments-hint-${f.id}`}
                          value={f.attachmentsPolicy}
                          disabled={save.isPending}
                          onChange={(e) => save.mutate({ id: f.id, body: { attachmentsPolicy: e.target.value as FormRecord["attachmentsPolicy"] } })}
                        >
                          <option value="reference">{t("attachments.reference")}</option>
                          {/* R-KB-7 "copy" is stored by the API but not implemented by the worker yet: offered as unavailable. */}
                          <option value="copy" disabled>
                            {t("attachments.copySoon")}
                          </option>
                        </select>
                        <div className="tiny" id={`attachments-hint-${f.id}`}>
                          {f.attachmentsPolicy === "copy" ? t("attachments.copyStored") : t("attachments.copyHint")}
                        </div>
                      </td>
                      <td>
                        <Button
                          size="sm"
                          aria-expanded={open}
                          aria-controls={`form-panel-${f.id}`}
                          aria-label={`${open ? t("closePanel") : t("openPanel")} ${f.name}`}
                          onClick={() => setOpenId(open ? null : f.id)}
                        >
                          {open ? t("closePanel") : t("openPanel")}
                        </Button>
                      </td>
                    </tr>
                    {open ? (
                      <tr className="adm-detail-row">
                        <td colSpan={COLUMNS} id={`form-panel-${f.id}`}>
                          <FormPanel form={f} />
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
