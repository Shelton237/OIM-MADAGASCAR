"use client";

import { useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { SiteType } from "@mdp/shared";
import { isApiError } from "@/features/shell/lib/api";
import { Button } from "@/features/shell/ui/Button";
import { Dialog } from "@/features/shell/ui/Dialog";
import { CheckField, FormError, SelectField, TextField } from "@/features/shell/ui/Fields";
import { useToast } from "@/features/shell/ui/Toast";
import { adminErrorMessage } from "../errors";
import { createSite, updateSite, type SiteRecord, type SiteUpdate } from "./api";
import { LIMITS, SITE_KINDS, parseCoordinate } from "./import-model";
import { UnitPicker, type PickedUnit } from "./UnitPicker";

/** Creates or edits a monitoring site (R-GEO-2). The unit is found by point in polygon unless one is picked. */
export function SiteDialog({ site, onClose }: { site: SiteRecord | null; onClose: () => void }) {
  const t = useTranslations("adm.geoImport");
  const te = useTranslations("adm.errors");
  const { notify } = useToast();
  const queryClient = useQueryClient();
  const [form, setForm] = useState({
    code: site?.code ?? "",
    name: site?.name ?? "",
    type: (site?.type ?? "other") as SiteType,
    latitude: site ? String(site.latitude) : "",
    longitude: site ? String(site.longitude) : "",
    iomCode: site?.iomCode ?? "",
    dhis2OrgUnitId: site?.dhis2OrgUnitId ?? "",
    active: site?.active ?? true,
  });
  const initialUnit = site?.unitId && site.unitAssignment === "manual" ? { id: site.unitId, label: site.unitName ?? site.unitId } : null;
  const [unit, setUnit] = useState<PickedUnit | null>(initialUnit);
  const [unitText, setUnitText] = useState(initialUnit?.label ?? "");
  const [submitted, setSubmitted] = useState(false);

  const lat = parseCoordinate(form.latitude);
  const lon = parseCoordinate(form.longitude);
  const errors = {
    code: site ? null : form.code.trim() === "" ? t("required") : form.code.trim().length > LIMITS.code ? t("tooLongField") : null,
    name: form.name.trim() === "" ? t("required") : form.name.trim().length > LIMITS.text ? t("tooLongField") : null,
    latitude: form.latitude.trim() === "" ? t("required") : !(lat >= -90 && lat <= 90) ? t("sites.latitudeRange") : null,
    longitude: form.longitude.trim() === "" ? t("required") : !(lon >= -180 && lon <= 180) ? t("sites.longitudeRange") : null,
    iomCode: form.iomCode.trim().length > LIMITS.code ? t("tooLongField") : null,
    dhis2OrgUnitId: form.dhis2OrgUnitId.trim().length > LIMITS.code ? t("tooLongField") : null,
    unit: unitText.trim() !== "" && !unit ? t("sites.unitNotPicked") : null,
  };
  const valid = Object.values(errors).every((e) => !e);
  const show = (e: string | null) => (submitted ? e : null);

  const save = useMutation({
    mutationFn: () => {
      const iomCode = form.iomCode.trim();
      const dhis2 = form.dhis2OrgUnitId.trim();
      if (!site) {
        return createSite({
          code: form.code.trim(),
          name: form.name.trim(),
          type: form.type,
          latitude: lat,
          longitude: lon,
          ...(unit ? { unitId: unit.id } : {}),
          ...(iomCode ? { iomCode } : {}),
          ...(dhis2 ? { dhis2OrgUnitId: dhis2 } : {}),
        });
      }
      const patch: SiteUpdate = {};
      if (form.name.trim() !== site.name) patch.name = form.name.trim();
      if (form.type !== site.type) patch.type = form.type;
      if (lat !== site.latitude) patch.latitude = lat;
      if (lon !== site.longitude) patch.longitude = lon;
      if (iomCode !== (site.iomCode ?? "")) patch.iomCode = iomCode || null;
      if (dhis2 !== (site.dhis2OrgUnitId ?? "")) patch.dhis2OrgUnitId = dhis2 || null;
      if (form.active !== site.active) patch.active = form.active;
      // A manual unit is sent when changed; clearing it returns the site to automatic attachment (point in polygon).
      if ((unit?.id ?? null) !== (initialUnit?.id ?? null)) patch.unitId = unit?.id ?? null;
      if (Object.keys(patch).length === 0) return Promise.resolve(site);
      return updateSite(site.id, patch);
    },
    onSuccess: async () => {
      notify(t("sites.saved"));
      await queryClient.invalidateQueries({ queryKey: ["admin", "geo"] });
      onClose();
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    setSubmitted(true);
    if (valid) save.mutate();
  }

  const saveError = save.isError ? (isApiError(save.error, "conflict") ? t("sites.codeTaken") : adminErrorMessage(te, save.error)) : null;

  return (
    <Dialog title={site ? t("sites.editTitle", { code: site.code }) : t("sites.createTitle")} onClose={onClose} hideClose>
      <form onSubmit={submit} noValidate>
        {saveError ? <FormError>{saveError}</FormError> : null}
        {submitted && !valid ? <FormError>{t("sites.invalid")}</FormError> : null}
        <div className="geo-form-grid">
          {site ? (
            <TextField label={t("sites.field.code")} value={site.code} readOnly help={t("sites.codeFixed")} />
          ) : (
            <TextField
              label={t("sites.field.code")}
              value={form.code}
              required
              maxLength={LIMITS.code}
              error={show(errors.code)}
              onChange={(e) => setForm({ ...form, code: e.target.value })}
              data-autofocus
            />
          )}
          <TextField
            label={t("sites.field.name")}
            value={form.name}
            required
            maxLength={LIMITS.text}
            error={show(errors.name)}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
          <SelectField label={t("sites.field.type")} value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value as SiteType })}>
            {SITE_KINDS.map((k) => (
              <option key={k} value={k}>
                {t(`siteType.${k}`)}
              </option>
            ))}
          </SelectField>
          <TextField
            label={t("sites.field.latitude")}
            help={t("sites.latitudeHelp")}
            inputMode="decimal"
            value={form.latitude}
            required
            error={show(errors.latitude)}
            onChange={(e) => setForm({ ...form, latitude: e.target.value })}
          />
          <TextField
            label={t("sites.field.longitude")}
            help={t("sites.longitudeHelp")}
            inputMode="decimal"
            value={form.longitude}
            required
            error={show(errors.longitude)}
            onChange={(e) => setForm({ ...form, longitude: e.target.value })}
          />
          <UnitPicker
            label={t("sites.field.unit")}
            help={site && site.unitAssignment !== "manual" ? t("sites.unitHelpCurrent", { unit: site.unitName ?? t("sites.assignment.none") }) : t("sites.unitHelp")}
            error={show(errors.unit)}
            value={unit}
            onChange={setUnit}
            onText={setUnitText}
          />
          <TextField
            label={t("sites.field.iomCode")}
            value={form.iomCode}
            maxLength={LIMITS.code}
            error={show(errors.iomCode)}
            onChange={(e) => setForm({ ...form, iomCode: e.target.value })}
          />
          <TextField
            label={t("sites.field.dhis2OrgUnitId")}
            value={form.dhis2OrgUnitId}
            maxLength={LIMITS.code}
            error={show(errors.dhis2OrgUnitId)}
            onChange={(e) => setForm({ ...form, dhis2OrgUnitId: e.target.value })}
          />
        </div>
        {site ? <CheckField label={t("sites.field.active")} checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} /> : null}
        <div className="ui-dialog-actions">
          <Button onClick={onClose} disabled={save.isPending}>
            {t("cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={save.isPending} aria-busy={save.isPending}>
            {t("sites.save")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
