"use client";

import { useLocale, useTranslations } from "next-intl";
import { CheckField, SelectField, TextField } from "@/features/shell/ui/Fields";
import { Button } from "@/features/shell/ui/Button";
import { useAdminUnits, useFormFields, useForms, useSites } from "../api/hooks";
import { localized } from "../lib/localized";
import type { FieldFilter, FieldOperator, FilterKey, FilterSet, PeriodFilter, PeriodPreset } from "../types";

const PRESETS: PeriodPreset[] = ["last7", "last30", "last90", "last365", "all"];

function periodValue(p: PeriodFilter | undefined): string {
  if (!p) return "last30";
  return p.kind === "preset" ? p.preset : "custom";
}

interface RowProps {
  inheritable: boolean;
  label: string;
  on: boolean;
  toggle: (checked: boolean) => void;
  children: React.ReactNode;
}

/** Wraps a control with the "override" checkbox in widget mode (R-DB-4). */
function Row({ inheritable, label, on, toggle, children }: RowProps) {
  const t = useTranslations("dsb.filters");
  if (!inheritable) return <div className="dsb-filter-row">{children}</div>;
  return (
    <div className="dsb-filter-row">
      <CheckField label={t("override", { filter: label })} checked={on} onChange={(e) => toggle(e.target.checked)} />
      {on ? children : <p className="tiny">{t("inherited")}</p>}
    </div>
  );
}

interface FilterEditorProps {
  projectId: string;
  value: FilterSet;
  onChange: (next: FilterSet) => void;
  /**
   * Widget mode: every filter starts inherited from the dashboard and is only applied once the user ticks
   * "override" (R-DB-4). Dashboard mode edits the global filters directly.
   */
  inheritable?: boolean;
  /** Form whose fields feed the field filters when the set itself names none (the inherited form). */
  fallbackFormId?: string;
  idPrefix?: string;
}

/** Edits a FilterSet: period, administrative unit, site, form, form fields (R-DB-3). */
export function FilterEditor({ projectId, value, onChange, inheritable, fallbackFormId, idPrefix = "flt" }: FilterEditorProps) {
  const t = useTranslations("dsb.filters");
  const locale = useLocale();
  const sites = useSites(projectId);
  const units = useAdminUnits(projectId);
  const forms = useForms(projectId);
  const formId = value.formId || fallbackFormId;
  const fields = useFormFields(formId);

  const set = (patch: Partial<FilterSet>) => onChange({ ...value, ...patch });
  const clear = (key: FilterKey) => {
    const next = { ...value };
    delete next[key];
    onChange(next);
  };
  const isOverridden = (key: FilterKey) => value[key] !== undefined;

  const row = (k: FilterKey, label: string, defaultValue: Partial<FilterSet>) => ({
    inheritable: Boolean(inheritable),
    label,
    on: isOverridden(k),
    toggle: (checked: boolean) => (checked ? set(defaultValue) : clear(k)),
  });

  const period = value.period;
  const presetValue = periodValue(period);

  function addField() {
    const first = fields.data?.[0];
    if (!first) return;
    set({ fields: [...(value.fields ?? []), { field: first.key, op: "eq", values: [] }] });
  }
  function patchField(i: number, patch: Partial<FieldFilter>) {
    const list = [...(value.fields ?? [])];
    list[i] = { ...(list[i] as FieldFilter), ...patch };
    set({ fields: list });
  }

  return (
    <div className="dsb-filter-editor">
      <Row {...row("period", t("key.period"), { period: { kind: "preset", preset: "last30" } })}>
        <fieldset className="dsb-fieldset">
          <legend className="ui-label">{t("period")}</legend>
          <SelectField
            label={t("periodPreset")}
            id={`${idPrefix}-period`}
            value={presetValue}
            onChange={(e) => {
              const v = e.target.value;
              if (v === "custom") set({ period: { kind: "range", from: "", to: "" } });
              else set({ period: { kind: "preset", preset: v as PeriodPreset } });
            }}
          >
            {PRESETS.map((p) => (
              <option key={p} value={p}>
                {t(`preset.${p}`)}
              </option>
            ))}
            <option value="custom">{t("preset.custom")}</option>
          </SelectField>
          {period?.kind === "range" ? (
            <div className="dsb-row">
              <TextField
                label={t("from")}
                type="date"
                id={`${idPrefix}-from`}
                value={period.from ?? ""}
                onChange={(e) => set({ period: { kind: "range", from: e.target.value, to: period.to } })}
              />
              <TextField
                label={t("to")}
                type="date"
                id={`${idPrefix}-to`}
                value={period.to ?? ""}
                onChange={(e) => set({ period: { kind: "range", from: period.from, to: e.target.value } })}
              />
            </div>
          ) : null}
        </fieldset>
      </Row>

      <Row {...row("adminUnitIds", t("key.adminUnitIds"), { adminUnitIds: [] })}>
        <SelectField
          label={t("adminUnit")}
          id={`${idPrefix}-units`}
          multiple
          size={4}
          help={t("multiHelp")}
          value={value.adminUnitIds ?? []}
          onChange={(e) => set({ adminUnitIds: Array.from(e.target.selectedOptions, (o) => o.value) })}
        >
          {(units.data ?? []).map((u) => (
            <option key={u.id} value={u.id}>
              {localized(u.name, locale)}
            </option>
          ))}
        </SelectField>
      </Row>

      <Row {...row("siteIds", t("key.siteIds"), { siteIds: [] })}>
        <SelectField
          label={t("site")}
          id={`${idPrefix}-sites`}
          multiple
          size={4}
          help={t("multiHelp")}
          value={value.siteIds ?? []}
          onChange={(e) => set({ siteIds: Array.from(e.target.selectedOptions, (o) => o.value) })}
        >
          {(sites.data ?? []).map((s) => (
            <option key={s.id} value={s.id}>
              {localized(s.name, locale, s.shortName)}
            </option>
          ))}
        </SelectField>
      </Row>

      <Row {...row("formId", t("key.formId"), { formId: "" })}>
        <SelectField
          label={t("form")}
          id={`${idPrefix}-form`}
          value={value.formId ?? ""}
          onChange={(e) => set({ formId: e.target.value, fields: [] })}
        >
          <option value="">{t("allForms")}</option>
          {(forms.data ?? []).map((f) => (
            <option key={f.id} value={f.id}>
              {localized(f.name, locale)}
              {f.version ? ` (${f.version})` : ""}
            </option>
          ))}
        </SelectField>
      </Row>

      <Row {...row("fields", t("key.fields"), { fields: [] })}>
        <fieldset className="dsb-fieldset">
          <legend className="ui-label">{t("fields")}</legend>
          {!formId ? <p className="tiny">{t("fieldsNeedForm")}</p> : null}
          {(value.fields ?? []).map((f, i) => {
            const def = fields.data?.find((x) => x.key === f.field);
            const choices = def?.choices;
            return (
              <div className="dsb-row dsb-field-filter" key={i}>
                <SelectField
                  label={t("field")}
                  id={`${idPrefix}-field-${i}`}
                  value={f.field}
                  onChange={(e) => patchField(i, { field: e.target.value, values: [] })}
                >
                  {(fields.data ?? []).map((x) => (
                    <option key={x.key} value={x.key}>
                      {localized(x.label, locale, x.key)}
                    </option>
                  ))}
                </SelectField>
                <SelectField
                  label={t("operator")}
                  id={`${idPrefix}-op-${i}`}
                  value={f.op}
                  onChange={(e) => patchField(i, { op: e.target.value as FieldOperator })}
                >
                  <option value="eq">{t("op.eq")}</option>
                  <option value="neq">{t("op.neq")}</option>
                  {choices ? <option value="in">{t("op.in")}</option> : null}
                </SelectField>
                {choices ? (
                  <SelectField
                    label={t("values")}
                    id={`${idPrefix}-values-${i}`}
                    multiple={f.op === "in"}
                    size={f.op === "in" ? 4 : undefined}
                    value={f.op === "in" ? f.values : (f.values[0] ?? "")}
                    onChange={(e) => patchField(i, { values: Array.from(e.target.selectedOptions, (o) => o.value).filter(Boolean) })}
                  >
                    {f.op === "in" ? null : <option value="">{t("chooseValue")}</option>}
                    {choices.map((c) => (
                      <option key={c.key} value={c.key}>
                        {localized(c.label, locale, c.key)}
                      </option>
                    ))}
                  </SelectField>
                ) : (
                  <TextField
                    label={t("values")}
                    id={`${idPrefix}-values-${i}`}
                    value={f.values[0] ?? ""}
                    onChange={(e) => patchField(i, { values: e.target.value ? [e.target.value] : [] })}
                  />
                )}
                <Button
                  size="sm"
                  aria-label={t("removeField", { n: i + 1 })}
                  onClick={() => set({ fields: (value.fields ?? []).filter((_, j) => j !== i) })}
                >
                  {t("remove")}
                </Button>
              </div>
            );
          })}
          <Button size="sm" disabled={!formId || !fields.data?.length} onClick={addField}>
            {t("addField")}
          </Button>
        </fieldset>
      </Row>

      <Row {...row("validatedOnly", t("key.validatedOnly"), { validatedOnly: true })}>
        <CheckField
          label={t("validatedOnly")}
          checked={Boolean(value.validatedOnly)}
          onChange={(e) => set({ validatedOnly: e.target.checked })}
        />
      </Row>
    </div>
  );
}
