"use client";

import { Fragment, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { accessibleProjectIds } from "@mdp/shared";
import { useCan, useSession } from "@/features/shell/auth/SessionProvider";
import { fetchProjectList } from "@/features/shell/lib/context-api";
import { Button } from "@/features/shell/ui/Button";
import { EmptyState, ErrorState, LoadingState } from "@/features/shell/ui/States";
import { StatusTag } from "@/features/shell/ui/Tags";
import { useToast } from "@/features/shell/ui/Toast";
import { adminErrorMessage } from "../errors";
import { fetchForms, importXlsform, refreshForms, updateForm, type FormRecord, type FormUpdate, type XlsformImportResult } from "./api";
import { FormPanel } from "./FormPanel";
import { IndicatorPackCard } from "./IndicatorPackCard";
import "./kobo.css";

const COLUMNS = 6;

/**
 * Forms discovered on KoBo, their mapping to projects (R-KB-1) and, per form, the actions and field mapping.
 * Versions archived keep their data (R-KB-4).
 */
export function FormsPage() {
  const t = useTranslations("adm.forms");
  const te = useTranslations("adm.errors");
  const locale = useLocale();
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const { user } = useSession();
  const mappable = accessibleProjectIds(user, "form:map");
  const isConnectorAdmin = useCan("connector:manage");
  const [openId, setOpenId] = useState<string | null>(null);
  const [imported, setImported] = useState<XlsformImportResult | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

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
  // XLSForm import (ADR-0023): configures a questionnaire before the KoBo account exists; attached to the asset later.
  const importFile = useMutation({
    mutationFn: importXlsform,
    onSuccess: async (r) => {
      setImported(r);
      notify(r.form.created ? t("import.created", { form: r.form.name }) : r.version.created ? t("import.versioned", { form: r.form.name, version: r.version.number }) : t("import.unchanged", { form: r.form.name }));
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
        <div className="kobo-actions">
          {isConnectorAdmin ? (
            <>
              <input
                ref={fileInput}
                type="file"
                accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                className="sr-only"
                aria-label={t("import.file")}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (file) importFile.mutate(file);
                }}
              />
              <Button variant="secondary" onClick={() => fileInput.current?.click()} disabled={importFile.isPending} aria-busy={importFile.isPending}>
                {t("import.button")}
              </Button>
            </>
          ) : null}
          <Button onClick={() => refresh.mutate()} disabled={refresh.isPending}>
            {t("refresh")}
          </Button>
        </div>
      </div>
      {imported ? (
        <div className="ui-card kobo-import" role="status" aria-live="polite">
          <div className="adm-section-head">
            <h2 className="kobo-import-title">{t("import.resultTitle", { form: imported.form.name })}</h2>
            <Button size="sm" variant="ghost" onClick={() => setImported(null)}>
              {t("import.dismiss")}
            </Button>
          </div>
          <dl className="adm-kv">
            <dt>{t("import.idString")}</dt>
            <dd>
              <code>{imported.idString}</code>
            </dd>
            <dt>{t("import.version")}</dt>
            <dd>{t("import.versionValue", { version: imported.version.number, fields: imported.version.fieldCount })}</dd>
            <dt>{t("import.preset")}</dt>
            <dd>
              {imported.preset
                ? `${locale.startsWith("en") ? imported.preset.label.en : imported.preset.label.fr} - ${imported.preset.applied ? t("import.presetApplied") : t("import.presetProposed")}`
                : t("import.presetNone")}
            </dd>
          </dl>
          {imported.choiceListIssues.length ? (
            <>
              <h3 className="kobo-import-sub">{t("import.listsTitle")}</h3>
              <p className="small">{t("import.listsHelp")}</p>
              <ul className="kobo-import-lists">
                {imported.choiceListIssues.map((c) => (
                  <li key={c.listName}>
                    <code>{c.listName}</code> - {t(`import.listReason.${c.reason}`, { source: c.source ?? "" })}{" "}
                    <span className="tiny">({t("import.listQuestions", { count: c.questions.length })})</span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          {imported.warnings.length ? (
            <ul className="kobo-import-lists">
              {imported.warnings.map((w) => (
                <li key={w} className="small">
                  {w}
                </li>
              ))}
            </ul>
          ) : null}
          <p className="small">{imported.form.offline ? t("import.offlineHelp") : t("import.attachedHelp")}</p>
        </div>
      ) : null}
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
                        {f.offline ? (
                          <>
                            {" "}
                            <StatusTag tone="info">{t("offline")}</StatusTag>
                          </>
                        ) : null}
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
      <IndicatorPackCard />
    </section>
  );
}
