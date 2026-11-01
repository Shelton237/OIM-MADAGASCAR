"use client";

import { useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { normalisationConfigSchema } from "@mdp/shared";
import { Button } from "@/features/shell/ui/Button";
import { CheckField, FormError, SelectField, TextField } from "@/features/shell/ui/Fields";
import { EmptyState, ErrorState, LoadingState } from "@/features/shell/ui/States";
import { Banner } from "@/features/shell/ui/Tags";
import { useToast } from "@/features/shell/ui/Toast";
import { adminErrorMessage } from "../errors";
import { fetchCatalog, fieldLabel, updateForm, validationIssues, type CatalogField, type FormNormalisation, type FormRecord } from "./api";

/**
 * "Field mapping" editor of one form (SRS 5.1): which question holds the event date, the place, the head count and the
 * aggregated attributes, plus the personal fields excluded before storage (R-NF-15). The server validates (zod) and
 * answers 422 with issue paths, shown next to the matching control.
 */

type Section = "time" | "place" | "subject";
type RoleKey =
  | "time.field"
  | "place.regionField"
  | "place.districtField"
  | "place.communeField"
  | "place.labelField"
  | "place.siteField"
  | "place.geopointField"
  | "subject.countField";

const TEXTUAL = ["text", "select_one", "integer"];
/** Question types offered for each role; "show all questions" lifts the filter. */
const ROLES: { key: RoleKey; types: string[] }[] = [
  { key: "time.field", types: ["date", "datetime"] },
  { key: "place.regionField", types: TEXTUAL },
  { key: "place.districtField", types: TEXTUAL },
  { key: "place.communeField", types: TEXTUAL },
  { key: "place.labelField", types: TEXTUAL },
  { key: "place.siteField", types: TEXTUAL },
  { key: "place.geopointField", types: ["geopoint"] },
  { key: "subject.countField", types: ["integer", "decimal", "calculate"] },
];
const ATTRIBUTE_TYPES = ["select_one", "select_multiple", "text", "integer", "decimal", "calculate"];
/** Structural entries of the catalog that hold no answer. */
const NOT_A_QUESTION = new Set(["group", "repeat", "note"]);
const SUBJECT_KINDS = ["individual", "household", "group", "aggregate"] as const;

function splitKey(key: RoleKey): [Section, string] {
  const [section, field] = key.split(".") as [Section, string];
  return [section, field];
}

function getRole(n: FormNormalisation, key: RoleKey): string {
  const [section, field] = splitKey(key);
  const value = (n[section] as Record<string, unknown> | undefined)?.[field];
  return typeof value === "string" ? value : "";
}

function setRole(n: FormNormalisation, key: RoleKey, value: string): FormNormalisation {
  const [section, field] = splitKey(key);
  const next: Record<string, unknown> = { ...(n[section] as Record<string, unknown>) };
  if (value) next[field] = value;
  else delete next[field];
  return { ...n, [section]: next } as FormNormalisation;
}

interface AttributeRow {
  name: string;
  path: string;
}

/** Defaults come from the shared schema, so the console never hard-codes them. */
function initialDraft(form: FormRecord): FormNormalisation {
  const parsed = normalisationConfigSchema.safeParse(form.normalisation ?? {});
  const base = parsed.success ? parsed.data : normalisationConfigSchema.parse({});
  return { ...base, excludeFields: [...(form.normalisation?.excludeFields ?? [])] };
}

export function FieldMapping({ form }: { form: FormRecord }) {
  const t = useTranslations("adm.forms.mapping");
  const te = useTranslations("adm.errors");
  const locale = useLocale();
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const catalog = useQuery({ queryKey: ["admin", "forms", form.id, "catalog"], queryFn: ({ signal }) => fetchCatalog(form.id, signal) });

  const [draft, setDraft] = useState<FormNormalisation>(() => initialDraft(form));
  const [attributes, setAttributes] = useState<AttributeRow[]>(() => Object.entries(draft.subject.attributes).map(([name, path]) => ({ name, path })));
  const [search, setSearch] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [issues, setIssues] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);

  const questions = useMemo(
    () => (catalog.data?.items ?? []).filter((f) => !f.dataTypes.every((d) => NOT_A_QUESTION.has(d))),
    [catalog.data],
  );
  const byPath = useMemo(() => new Map(questions.map((f) => [f.path, f])), [questions]);
  const needle = search.trim().toLowerCase();
  const label = (f: CatalogField) => fieldLabel(f.label, locale, f.path);
  const matches = (f: CatalogField) => !needle || f.path.toLowerCase().includes(needle) || label(f).toLowerCase().includes(needle);
  const optionText = (f: CatalogField) =>
    [`${label(f)} · ${f.path}`, f.typeConflict ? t("typeConflict") : null, f.inCurrentVersion ? null : t("removed")].filter(Boolean).join(" ");

  /** Options of one picker: compatible questions matching the search, plus the current value even when filtered out. */
  function optionsFor(types: string[], current: string): CatalogField[] {
    const list = questions.filter((f) => matches(f) && (showAll || f.dataTypes.some((d) => types.includes(d))));
    const selected = current ? byPath.get(current) : undefined;
    if (selected && !list.includes(selected)) list.unshift(selected);
    return list;
  }

  const excluded = new Set(draft.excludeFields ?? []);
  const exclusionList = [...questions.filter(matches), ...[...excluded].filter((p) => !byPath.has(p)).map((p) => ({ path: p, label: null, dataTypes: [], typeConflict: false, versions: [], inCurrentVersion: false }) as CatalogField)];

  function buildNormalisation(): { value: FormNormalisation; localIssues: Record<string, string> } {
    const localIssues: Record<string, string> = {};
    const attrs: Record<string, string> = {};
    attributes.forEach((a, i) => {
      const name = a.name.trim();
      if (!name && !a.path) return;
      if (!name) localIssues[`attr.${i}`] = t("attributeNameMissing");
      else if (!a.path) localIssues[`attr.${i}`] = t("attributeFieldMissing");
      else if (name in attrs) localIssues[`attr.${i}`] = t("attributeDuplicate");
      else attrs[name] = a.path;
    });
    return { value: { ...draft, subject: { ...draft.subject, attributes: attrs } }, localIssues };
  }

  const save = useMutation({
    mutationFn: (normalisation: FormNormalisation) => updateForm(form.id, { normalisation }),
    onSuccess: async () => {
      setIssues({});
      setFormError(null);
      notify(t("saved"));
      await queryClient.invalidateQueries({ queryKey: ["admin", "forms"] });
    },
    onError: (e) => {
      const found = validationIssues(e, "normalisation");
      setIssues(found);
      setFormError(adminErrorMessage(te, e));
    },
  });

  function submit() {
    const { value, localIssues } = buildNormalisation();
    if (Object.keys(localIssues).length) {
      setIssues(localIssues);
      setFormError(t("fixErrors"));
      return;
    }
    save.mutate(value);
  }

  const issueFor = (key: string) => (issues[key] ? t("invalid", { detail: issues[key] }) : null);
  const exclusionIssue = Object.entries(issues).find(([k]) => k === "excludeFields" || k.startsWith("excludeFields."))?.[1];
  const roleKeys = new Set<string>(ROLES.map((r) => r.key));
  const handled = (k: string) => roleKeys.has(k) || k.startsWith("attr.") || k.startsWith("subject.attributes") || k.startsWith("excludeFields") || k === "time.timezone" || k === "subject.kind";
  const otherIssues = Object.entries(issues).filter(([k]) => !handled(k));

  if (catalog.isPending) return <LoadingState rows={3} />;
  if (catalog.isError) return <ErrorState message={adminErrorMessage(te, catalog.error)} onRetry={() => catalog.refetch()} />;
  if (questions.length === 0) return <EmptyState>{t("noSchema")}</EmptyState>;

  return (
    <div className="kobo-map">
      <p className="small">{t("intro")}</p>
      {formError ? <FormError>{formError}</FormError> : null}
      {otherIssues.length ? (
        <ul className="small">
          {otherIssues.map(([k, m]) => (
            <li key={k}>
              <code>{k}</code> {m}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="rep-toolbar">
        <TextField label={t("search")} type="search" value={search} onChange={(e) => setSearch(e.target.value)} />
        <CheckField label={t("showAll")} checked={showAll} onChange={(e) => setShowAll(e.target.checked)} />
      </div>

      <div className="kobo-map-grid">
        {ROLES.map((role) => {
          const current = getRole(draft, role.key);
          const warn = current && excluded.has(current) ? t("excludedConflict") : null;
          return (
            <SelectField
              key={role.key}
              label={t(`role.${role.key.replace(".", "_")}`)}
              help={t(`roleHelp.${role.key.replace(".", "_")}`)}
              value={current}
              error={issueFor(role.key) ?? warn}
              onChange={(e) => setDraft((d) => setRole(d, role.key, e.target.value))}
            >
              <option value="">{role.key === "time.field" ? t("autoTime") : t("none")}</option>
              {optionsFor(role.types, current).map((f) => (
                <option key={f.path} value={f.path}>
                  {optionText(f)}
                </option>
              ))}
            </SelectField>
          );
        })}
        <TextField
          label={t("timezone")}
          help={t("timezoneHelp")}
          value={draft.time.timezone}
          error={issueFor("time.timezone")}
          onChange={(e) => setDraft((d) => ({ ...d, time: { ...d.time, timezone: e.target.value } }))}
        />
        <SelectField
          label={t("subjectKind")}
          value={draft.subject.kind}
          error={issueFor("subject.kind")}
          onChange={(e) => setDraft((d) => ({ ...d, subject: { ...d.subject, kind: e.target.value as (typeof SUBJECT_KINDS)[number] } }))}
        >
          {SUBJECT_KINDS.map((k) => (
            <option key={k} value={k}>
              {t(`kind.${k}`)}
            </option>
          ))}
        </SelectField>
      </div>

      <fieldset className="kobo-exclude">
        <legend>{t("attributes")}</legend>
        <p className="small">{t("attributesHelp")}</p>
        {attributes.map((a, i) => {
          const err = issues[`attr.${i}`] ?? (a.name.trim() ? issues[`subject.attributes.${a.name.trim()}`] : undefined);
          return (
            <div className="kobo-attr" key={i}>
              <TextField
                label={t("attributeName")}
                value={a.name}
                maxLength={60}
                error={err ?? null}
                onChange={(e) => setAttributes((rows) => rows.map((r, j) => (j === i ? { ...r, name: e.target.value } : r)))}
              />
              <SelectField label={t("attributeField")} value={a.path} onChange={(e) => setAttributes((rows) => rows.map((r, j) => (j === i ? { ...r, path: e.target.value } : r)))}>
                <option value="">{t("none")}</option>
                {optionsFor(ATTRIBUTE_TYPES, a.path).map((f) => (
                  <option key={f.path} value={f.path}>
                    {optionText(f)}
                  </option>
                ))}
              </SelectField>
              <Button size="sm" onClick={() => setAttributes((rows) => rows.filter((_, j) => j !== i))} aria-label={t("removeAttribute", { name: a.name || String(i + 1) })}>
                {t("remove")}
              </Button>
            </div>
          );
        })}
        <Button size="sm" onClick={() => setAttributes((rows) => [...rows, { name: "", path: "" }])}>
          {t("addAttribute")}
        </Button>
      </fieldset>

      <fieldset className="kobo-exclude" aria-describedby={`exclude-help-${form.id}`}>
        <legend>{t("exclude", { count: excluded.size })}</legend>
        <p className="small" id={`exclude-help-${form.id}`}>
          {t("excludeHelp")}
        </p>
        {/* Exclusion is one-way (ADR-0011, ADR-0027): said next to the list, not only in the documentation. */}
        <Banner tone="warning">{t("excludeIrreversible")}</Banner>
        {exclusionIssue ? <FormError>{t("invalid", { detail: exclusionIssue })}</FormError> : null}
        <div className="kobo-exclude-list">
          {exclusionList.length === 0 ? (
            <span className="small kobo-muted">{t("noMatch")}</span>
          ) : (
            exclusionList.map((f) => (
              <CheckField
                key={f.path}
                label={optionText(f)}
                checked={excluded.has(f.path)}
                onChange={(e) =>
                  setDraft((d) => {
                    const set = new Set(d.excludeFields ?? []);
                    if (e.target.checked) set.add(f.path);
                    else set.delete(f.path);
                    return { ...d, excludeFields: [...set] };
                  })
                }
              />
            ))
          )}
        </div>
      </fieldset>

      <p className="small">{t("reprocessHint")}</p>
      <div className="kobo-actions">
        <Button
          onClick={() => {
            const fresh = initialDraft(form);
            setDraft(fresh);
            setAttributes(Object.entries(fresh.subject.attributes).map(([name, path]) => ({ name, path })));
            setIssues({});
            setFormError(null);
          }}
          disabled={save.isPending}
        >
          {t("reset")}
        </Button>
        <Button variant="primary" onClick={submit} disabled={save.isPending} aria-busy={save.isPending}>
          {t("save")}
        </Button>
      </div>
    </div>
  );
}
