"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Button } from "@/features/shell/ui/Button";
import { Dialog } from "@/features/shell/ui/Dialog";
import { SelectField, TextField } from "@/features/shell/ui/Fields";
import { useFormFields, useIndicators } from "../api/hooks";
import { FilterEditor } from "../filters/FilterEditor";
import { localized } from "../lib/localized";
import { WIDGET_META } from "../lib/widgets";
import { DATA_WIDGET_TYPES, WIDGET_TYPES, type GroupBy, type TimeStep, type WidgetConfig, type WidgetType } from "../types";

/** Configuration dialog of one widget: type, indicator, breakdown, local filters, options (R-DB-3). */
export function WidgetEditor({
  projectId,
  initial,
  inheritedFormId,
  onSave,
  onCancel,
}: {
  projectId: string;
  initial: WidgetConfig;
  /** Form set on the dashboard filters, used to list fields when the widget names none. */
  inheritedFormId?: string;
  onSave: (widget: WidgetConfig) => void;
  onCancel: () => void;
}) {
  const t = useTranslations("dsb.editor");
  const tt = useTranslations("dsb.widget.type");
  const tg = useTranslations("dsb.group");
  const common = useTranslations("common");
  const locale = useLocale();
  const [w, setW] = useState<WidgetConfig>(initial);
  const indicators = useIndicators(projectId);
  const formId = w.filters.formId || inheritedFormId;
  const fields = useFormFields(w.groupBy === "field" ? formId : undefined);

  const isData = DATA_WIDGET_TYPES.includes(w.type);
  const meta = WIDGET_META[w.type];
  const indicator = indicators.data?.find((i) => i.id === w.indicatorId);
  const groups = meta.groups.filter((g) => !indicator?.dimensions || g === "none" || indicator.dimensions.includes(g));
  const missingIndicator = isData && !w.indicatorId;

  function changeType(type: WidgetType) {
    const m = WIDGET_META[type];
    setW({
      ...w,
      type,
      groupBy: m.groupBy,
      step: m.groupBy === "time" ? (w.step ?? "day") : undefined,
      layout: { ...w.layout, h: m.layout.h },
    });
  }

  return (
    <Dialog title={t("title")} onClose={onCancel} hideClose>
      <form
        className="dsb-editor"
        onSubmit={(e) => {
          e.preventDefault();
          if (!missingIndicator) onSave(w);
        }}
      >
        <SelectField label={t("type")} value={w.type} onChange={(e) => changeType(e.target.value as WidgetType)} data-autofocus>
          {WIDGET_TYPES.map((type) => (
            <option key={type} value={type}>
              {tt(type)}
            </option>
          ))}
        </SelectField>
        <TextField label={t("widgetTitle")} help={t("titleHelp")} value={w.title} onChange={(e) => setW({ ...w, title: e.target.value })} />

        {isData ? (
          <>
            <SelectField
              label={t("indicator")}
              value={w.indicatorId ?? ""}
              error={missingIndicator ? t("indicatorRequired") : null}
              onChange={(e) => setW({ ...w, indicatorId: e.target.value || undefined })}
            >
              <option value="">{t("chooseIndicator")}</option>
              {(indicators.data ?? []).map((i) => (
                <option key={i.id} value={i.id}>
                  {localized(i.label, locale, i.code)}
                  {i.unit ? ` (${i.unit})` : ""}
                </option>
              ))}
            </SelectField>

            {groups.length > 1 || (groups.length === 1 && groups[0] !== "none") ? (
              <SelectField
                label={t("groupBy")}
                value={w.groupBy ?? groups[0]}
                onChange={(e) => setW({ ...w, groupBy: e.target.value as GroupBy })}
              >
                {groups.map((g) => (
                  <option key={g} value={g}>
                    {tg(g)}
                  </option>
                ))}
              </SelectField>
            ) : null}

            {w.groupBy === "time" ? (
              <SelectField label={t("step")} value={w.step ?? "day"} onChange={(e) => setW({ ...w, step: e.target.value as TimeStep })}>
                {(["day", "week", "month"] as const).map((s) => (
                  <option key={s} value={s}>
                    {t(`stepOption.${s}`)}
                  </option>
                ))}
              </SelectField>
            ) : null}

            {w.groupBy === "field" ? (
              <SelectField
                label={t("groupField")}
                value={w.groupField ?? ""}
                help={!formId ? t("groupFieldNeedsForm") : undefined}
                onChange={(e) => setW({ ...w, groupField: e.target.value || undefined })}
              >
                <option value="">{t("chooseField")}</option>
                {(fields.data ?? []).map((f) => (
                  <option key={f.key} value={f.key}>
                    {localized(f.label, locale, f.key)}
                  </option>
                ))}
              </SelectField>
            ) : null}
          </>
        ) : null}

        {w.type === "text" ? (
          <div className="ui-field">
            <label className="ui-label" htmlFor="dsb-text">
              {t("text")}
            </label>
            <textarea
              id="dsb-text"
              className="ui-input"
              rows={5}
              maxLength={4000}
              value={w.options.text ?? ""}
              onChange={(e) => setW({ ...w, options: { ...w.options, text: e.target.value } })}
            />
            <span className="ui-help">{t("textHelp")}</span>
          </div>
        ) : null}

        {w.type === "gauge" ? (
          <div className="dsb-row">
            <TextField
              label={t("gaugeMin")}
              type="number"
              value={w.options.gaugeMin ?? 0}
              onChange={(e) => setW({ ...w, options: { ...w.options, gaugeMin: Number(e.target.value) } })}
            />
            <TextField
              label={t("gaugeMax")}
              type="number"
              value={w.options.gaugeMax ?? 100}
              onChange={(e) => setW({ ...w, options: { ...w.options, gaugeMax: Number(e.target.value) } })}
            />
          </div>
        ) : null}

        {w.type === "keyFigure" ? (
          <SelectField
            label={t("favourable")}
            help={t("favourableHelp")}
            value={w.options.favourable ?? ""}
            onChange={(e) =>
              setW({ ...w, options: { ...w.options, favourable: (e.target.value || undefined) as "up" | "down" | undefined } })
            }
          >
            <option value="">{t("favourableNone")}</option>
            <option value="up">{t("favourableUp")}</option>
            <option value="down">{t("favourableDown")}</option>
          </SelectField>
        ) : null}

        {w.type === "map" ? (
          <TextField
            label={t("mapLayer")}
            help={t("mapLayerHelp")}
            value={w.options.mapLayer ?? ""}
            onChange={(e) => setW({ ...w, options: { ...w.options, mapLayer: e.target.value || undefined } })}
          />
        ) : null}

        {isData ? (
          <details className="dsb-details">
            <summary>{t("localFilters")}</summary>
            <p className="tiny">{t("localFiltersHelp")}</p>
            <FilterEditor
              projectId={projectId}
              inheritable
              idPrefix="wf"
              value={w.filters}
              fallbackFormId={inheritedFormId}
              onChange={(filters) => setW({ ...w, filters })}
            />
          </details>
        ) : null}

        <div className="ui-dialog-actions">
          <Button onClick={onCancel}>{common("cancel")}</Button>
          <Button type="submit" variant="primary" disabled={missingIndicator}>
            {common("save")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
