"use client";

import { LogSourceLabel } from "./LogSourceLabel";
import { useId, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { accessibleProjectIds } from "@mdp/shared";
import { DataIcon } from "@/features/collection/icons";
import { useCan, useSession } from "@/features/shell/auth/SessionProvider";
import { fetchProjectList } from "@/features/shell/lib/context-api";
import { Button } from "@/features/shell/ui/Button";
import { SelectField } from "@/features/shell/ui/Fields";
import { EmptyState, ErrorState, LoadingState } from "@/features/shell/ui/States";
import { StatusTag, type Tone } from "@/features/shell/ui/Tags";
import { Tabs } from "@/features/shell/ui/Tabs";
import { useToast } from "@/features/shell/ui/Toast";
import { useDateTime } from "../common";
import { adminErrorMessage } from "../errors";
import { fetchFormRuns, fetchForms, importXlsform, refreshForms, updateForm, type FormRecord, type FormUpdate, type XlsformImportResult } from "./api";
import { FieldMapping } from "./FieldMapping";
import { FormPanel } from "./FormPanel";
import { FormUsage } from "./FormUsage";
import { IndicatorPackCard } from "./IndicatorPackCard";
import "./kobo.css";

const DETAIL_TABS = ["overview", "mapping", "usage", "versions", "journal"] as const;
type DetailTab = (typeof DETAIL_TABS)[number];

/**
 * State of a form as the platform knows it, from stored facts only: imported from a file and not attached to KoBo
 * yet, not attached to a project, last catch-up failed, caught up at least once, or never caught up so far.
 */
export const FORM_STATUSES = ["synced", "pending", "failing", "unmapped", "offline"] as const;
export type FormStatus = (typeof FORM_STATUSES)[number];
const STATUS_TONE: Record<FormStatus, Tone> = { synced: "success", pending: "neutral", failing: "danger", unmapped: "warning", offline: "info" };

export function formStatus(f: Pick<FormRecord, "offline" | "projectId" | "consecutiveFailures" | "lastCatchupAt">): FormStatus {
  if (f.offline) return "offline";
  if (!f.projectId) return "unmapped";
  if (f.consecutiveFailures) return "failing";
  return f.lastCatchupAt ? "synced" : "pending";
}

const currentVersion = (f: FormRecord) => f.versions.find((v) => v.id === f.currentVersionId) ?? f.versions.filter((v) => v.status === "active").sort((a, b) => b.number - a.number)[0] ?? null;

/**
 * KoBo forms (reference mock-up 08): the forms discovered or imported, their project (R-KB-1) and, for the form in
 * focus, its state and actions, its field mapping, where its data are used, its versions (archived ones keep their
 * data, R-KB-4) and its journal.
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
  const dt = useDateTime();
  const searchId = useId();
  const [openId, setOpenId] = useState<string | null>(null);
  // Tab chosen by the user for the form in focus; until then a form opens on its data usage, or on its overview
  // while it has no project (its usage belongs to a project).
  const [chosenTab, setTab] = useState<DetailTab | null>(null);
  const [search, setSearch] = useState("");
  const [projectFilter, setProjectFilter] = useState("");
  const [sourceFilter, setSourceFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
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

  const all = forms.data?.items ?? [];
  const needle = search.trim().toLowerCase();
  const visible = all.filter(
    (f) =>
      (!needle || f.name.toLowerCase().includes(needle) || f.assetUid.toLowerCase().includes(needle)) &&
      (!projectFilter || (projectFilter === "none" ? !f.projectId : f.projectId === projectFilter)) &&
      (!sourceFilter || (f.source ?? "kobo") === sourceFilter) &&
      (!statusFilter || formStatus(f) === statusFilter),
  );
  // The form in focus: the one chosen, else the first of the list; a form hidden by the filters leaves the focus.
  const selected = visible.find((f) => f.id === openId) ?? visible[0] ?? null;
  const tab: DetailTab = chosenTab ?? (selected?.projectId ? "usage" : "overview");
  const projectName = (id: string) => projects.data?.items.find((p) => p.id === id)?.name ?? t("list.unknownProject");

  return (
    <section aria-labelledby="forms-title" className="adm-grid">
      <div className="kobo-head">
        <h1 id="forms-title">{t("title")}</h1>
        <p className="small">{t("subtitle")}</p>
      </div>
      <div className="ui-card kobo-toolbar">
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
            <Button variant="primary" onClick={() => fileInput.current?.click()} disabled={importFile.isPending} aria-busy={importFile.isPending}>
              {t("import.button")}
            </Button>
          </>
        ) : null}
        <Button onClick={() => refresh.mutate()} disabled={refresh.isPending}>
          <DataIcon name="layers" size={18} />
          {t("refresh")}
        </Button>
        <div className="kobo-search">
          <label className="sr-only" htmlFor={searchId}>
            {t("search.label")}
          </label>
          <DataIcon name="search" size={18} />
          <input id={searchId} className="ui-input" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("search.placeholder")} maxLength={80} />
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
      <div className="ui-card kobo-filters">
        <SelectField label={t("filter.project")} value={projectFilter} onChange={(e) => setProjectFilter(e.target.value)}>
          <option value="">{t("filter.allProjects")}</option>
          <option value="none">{t("unmapped")}</option>
          {options.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </SelectField>
        <SelectField label={t("filter.source")} value={sourceFilter} onChange={(e) => setSourceFilter(e.target.value)}>
          <option value="">{t("filter.allSources")}</option>
          <option value="kobo">{t("source.kobo")}</option>
          <option value="xlsform">{t("source.xlsform")}</option>
        </SelectField>
        <SelectField label={t("filter.status")} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="">{t("filter.allStatuses")}</option>
          {FORM_STATUSES.map((st) => (
            <option key={st} value={st}>
              {t(`status.${st}`)}
            </option>
          ))}
        </SelectField>
      </div>
      {forms.isPending ? (
        <LoadingState />
      ) : forms.isError ? (
        <ErrorState message={adminErrorMessage(te, forms.error)} onRetry={() => forms.refetch()} />
      ) : forms.data.items.length === 0 ? (
        <EmptyState>{t("empty")}</EmptyState>
      ) : (
        <div className="kobo-split">
          <section className="ui-card kobo-list" aria-labelledby="forms-list-title">
            <h2 id="forms-list-title">
              <DataIcon name="layers" size={22} />
              {t("list.title", { count: visible.length })}
            </h2>
            {visible.length === 0 ? (
              <p className="small">{t("list.noMatch")}</p>
            ) : (
              <ul>
                {visible.map((f) => {
                  const st = formStatus(f);
                  const version = currentVersion(f);
                  return (
                    <li key={f.id}>
                      <button type="button" className="kobo-list-item" aria-current={selected?.id === f.id ? "true" : undefined} onClick={() => {
                          setOpenId(f.id);
                          setTab(null);
                        }}
                      >
                        <span className="kobo-list-text">
                          <strong>{f.name}</strong>
                          <span className="small">
                            {version ? t("list.version", { version: version.number }) : t("list.noVersion")} · {f.projectId ? t("list.project", { project: projectName(f.projectId) }) : t("list.unmapped")}
                          </span>
                        </span>
                        <StatusTag tone={STATUS_TONE[st]}>{t(`status.${st}`)}</StatusTag>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {selected ? (
            <section className="ui-card kobo-detail" aria-labelledby="form-detail-title">
              <div className="kobo-detail-head">
                <h2 id="form-detail-title">{selected.name}</h2>
                {currentVersion(selected) ? <StatusTag tone="info">{t("list.version", { version: currentVersion(selected)?.number ?? 0 })}</StatusTag> : null}
                <StatusTag tone={STATUS_TONE[formStatus(selected)]}>{t(`status.${formStatus(selected)}`)}</StatusTag>
              </div>
              <dl className="kobo-detail-meta">
                <div>
                  <dt>{t("col.project")}</dt>
                  <dd>
                    <select
                      className="ui-input"
                      aria-label={t("projectFor", { form: selected.name })}
                      value={selected.projectId ?? ""}
                      disabled={save.isPending}
                      onChange={(e) => save.mutate({ id: selected.id, body: { projectId: e.target.value || null } })}
                    >
                      <option value="">{t("unmapped")}</option>
                      {options.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                    {!selected.projectId ? <StatusTag tone="warning">{t("toMap")}</StatusTag> : null}
                  </dd>
                </div>
                <div>
                  <dt>{t("filter.source")}</dt>
                  <dd>
                    {t(`source.${selected.source === "xlsform" ? "xlsform" : "kobo"}`)}
                    <br />
                    <code>{selected.assetUid}</code>
                  </dd>
                </div>
                <div>
                  <dt>{t("detail.lastSync")}</dt>
                  <dd>{dt(selected.lastCatchupAt)}</dd>
                </div>
              </dl>
              <Tabs<DetailTab>
                label={t("detail.tabs")}
                value={tab}
                onChange={setTab}
                tabs={DETAIL_TABS.map((id) => ({ id, label: t(`tab.${id}`) }))}
              >
                {tab === "overview" ? (
                  <>
                    <FormPanel key={selected.id} form={selected} withMapping={false} />
                    <div className="kobo-attachments">
                      <label className="ui-label" htmlFor={`attachments-${selected.id}`}>
                        {t("col.attachments")}
                      </label>
                      <select
                        id={`attachments-${selected.id}`}
                        className="ui-input"
                        aria-describedby={`attachments-hint-${selected.id}`}
                        value={selected.attachmentsPolicy}
                        disabled={save.isPending}
                        onChange={(e) => save.mutate({ id: selected.id, body: { attachmentsPolicy: e.target.value as FormRecord["attachmentsPolicy"] } })}
                      >
                        <option value="reference">{t("attachments.reference")}</option>
                        {/* R-KB-7 "copy" is stored by the API but not implemented by the worker yet: offered as unavailable. */}
                        <option value="copy" disabled>
                          {t("attachments.copySoon")}
                        </option>
                      </select>
                      <div className="tiny" id={`attachments-hint-${selected.id}`}>
                        {selected.attachmentsPolicy === "copy" ? t("attachments.copyStored") : t("attachments.copyHint")}
                      </div>
                    </div>
                  </>
                ) : tab === "mapping" ? (
                  <FieldMapping key={selected.id} form={selected} />
                ) : tab === "usage" ? (
                  <FormUsage key={selected.id} form={selected} onOpenTab={setTab} />
                ) : tab === "versions" ? (
                  <FormVersions form={selected} />
                ) : (
                  <FormJournal key={selected.id} form={selected} />
                )}
              </Tabs>
            </section>
          ) : null}
        </div>
      )}
      <IndicatorPackCard />
    </section>
  );
}

/** Versions of a form: the archived ones keep their data (R-KB-4). */
function FormVersions({ form }: { form: FormRecord }) {
  const t = useTranslations("adm.forms");
  const dt = useDateTime();
  if (form.versions.length === 0) return <p className="small">{t("versions.none")}</p>;
  return (
    <div className="ui-tablewrap">
      <table className="ui-table">
        <caption className="sr-only">{t("versions.caption", { form: form.name })}</caption>
        <thead>
          <tr>
            <th scope="col">{t("versions.number")}</th>
            <th scope="col">{t("versions.status")}</th>
            <th scope="col">{t("versions.fields")}</th>
            <th scope="col">{t("col.submissions")}</th>
            <th scope="col">{t("versions.deployed")}</th>
          </tr>
        </thead>
        <tbody>
          {[...form.versions]
            .sort((a, b) => b.number - a.number)
            .map((v) => (
              <tr key={v.id}>
                <th scope="row">v{v.number}</th>
                <td>
                  <StatusTag tone={v.status === "active" ? "success" : "neutral"}>{t(`versions.${v.status}`)}</StatusTag>
                </td>
                <td className="num">{v.fieldCount}</td>
                <td className="num">{v.submissionCount}</td>
                <td>{dt(v.deployedAt ?? v.createdAt)}</td>
              </tr>
            ))}
        </tbody>
      </table>
    </div>
  );
}

/** Latest journal entries of the form. No submission content is shown (R-KB-6). */
function FormJournal({ form }: { form: FormRecord }) {
  const t = useTranslations("adm.forms");
  const tk = useTranslations("adm.kobo");
  const te = useTranslations("adm.errors");
  const dt = useDateTime();
  const runs = useQuery({ queryKey: ["admin", "kobo", "runs", "form", form.id], queryFn: ({ signal }) => fetchFormRuns(form.id, 20, signal), retry: false });
  if (runs.isPending) return <LoadingState rows={3} />;
  if (runs.isError) return <ErrorState message={adminErrorMessage(te, runs.error)} onRetry={() => runs.refetch()} />;
  if (runs.data.items.length === 0) return <p className="small">{t("journal.none")}</p>;
  return (
    <div className="ui-tablewrap">
      <table className="ui-table">
        <caption className="sr-only">{t("journal.caption", { form: form.name })}</caption>
        <thead>
          <tr>
            <th scope="col">{tk("col.when")}</th>
            <th scope="col">{tk("col.source")}</th>
            <th scope="col">{tk("col.result")}</th>
          </tr>
        </thead>
        <tbody>
          {runs.data.items.map((r) => (
            <tr key={r.id}>
              <td>{dt(r.at)}</td>
              <td>
                <LogSourceLabel source={r.source} />
              </td>
              <td>
                <StatusTag tone={r.result === "failure" ? "danger" : r.result === "success" ? "success" : r.result === "quarantined" || r.result === "alert" ? "warning" : "neutral"}>{tk(`result.${r.result}`)}</StatusTag>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
