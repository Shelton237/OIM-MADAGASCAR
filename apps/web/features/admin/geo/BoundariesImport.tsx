"use client";

import { useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AdminLevel } from "@mdp/shared";
import { Button } from "@/features/shell/ui/Button";
import { CheckField, FormError, SelectField, TextField } from "@/features/shell/ui/Fields";
import { Banner } from "@/features/shell/ui/Tags";
import { adminErrorMessage } from "../errors";
import { fetchUnitCodes, importBoundaryChunk, type BoundaryMeta } from "./api";
import {
  LEVELS, LIMITS, chunkFeatures, guessBoundaryCode, matchBoundaryCodes, mergeByCode, readBoundaryFile, readFileText, type BoundaryFile,
} from "./import-model";
import { FilePicker, ImportCard, ImportProgress, ResultCounts, toMb } from "./ImportParts";

const SHOWN_CODES = 30;

function CodeList({ title, codes }: { title: string; codes: string[] }) {
  const t = useTranslations("adm.geoImport");
  if (codes.length === 0) return null;
  return (
    <details className="geo-codes">
      <summary>{title}</summary>
      <p className="geo-code-list">
        {codes.slice(0, SHOWN_CODES).map((c, i) => (
          <code key={`${c}-${i}`}>{c}</code>
        ))}
      </p>
      {codes.length > SHOWN_CODES ? <p className="small">{t("issuesMore", { count: codes.length - SHOWN_CODES })}</p> : null}
    </details>
  );
}

const META_MAX = { name: 300, source: 500, vintage: 50, licence: 200 } as const;

/** GeoJSON boundary import (R-GEO-4): code property and level, comparison with the reference, chunked sending. */
export function BoundariesImport() {
  const t = useTranslations("adm.geoImport");
  const tl = useTranslations("adm.geo.level");
  const te = useTranslations("adm.errors");
  const queryClient = useQueryClient();
  const [file, setFile] = useState<(BoundaryFile & { name: string; bytes: number }) | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [codeProperty, setCodeProperty] = useState("");
  const [level, setLevel] = useState<AdminLevel | "">("");
  const [meta, setMeta] = useState({ name: "", source: "", vintage: "", licence: "" });
  const [makeCurrent, setMakeCurrent] = useState(true);
  const [touched, setTouched] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [final, setFinal] = useState<{ attached: number; unmatched: string[]; sitesReassigned: number; failed: string | null; done: number; total: number } | null>(null);

  const codes = useQuery({
    queryKey: ["admin", "geo", "codes", level],
    queryFn: ({ signal }) => fetchUnitCodes(level as AdminLevel, signal),
    enabled: file !== null && level !== "",
  });

  const match = useMemo(
    () => (file && codeProperty && codes.data ? matchBoundaryCodes(file.features, codeProperty, codes.data.items.map((c) => c.code)) : null),
    [file, codeProperty, codes.data],
  );
  const chunks = useMemo(() => (file && codeProperty ? chunkFeatures(mergeByCode(file.features, codeProperty)) : []), [file, codeProperty]);

  async function onFile(f: File) {
    setReadError(null);
    setFinal(null);
    setFile(null);
    setReading(true);
    try {
      const parsed = readBoundaryFile(await readFileText(f));
      const guess = guessBoundaryCode(parsed.properties);
      setCodeProperty(guess.property ?? "");
      setLevel(guess.level ?? "");
      setFile({ ...parsed, name: f.name, bytes: f.size });
    } catch (e) {
      const key = e instanceof Error && ["notJson", "notCollection", "noFeatures"].includes(e.message) ? e.message : "readFailed";
      setReadError(key === "readFailed" ? t("readFailed") : t(`boundaries.${key}`));
    } finally {
      setReading(false);
    }
  }

  const metaErrors = {
    name: meta.name.trim() === "" ? t("required") : meta.name.length > META_MAX.name ? t("tooLongField") : null,
    source: meta.source.trim() === "" ? t("required") : meta.source.length > META_MAX.source ? t("tooLongField") : null,
    vintage: meta.vintage.trim() === "" ? t("required") : meta.vintage.length > META_MAX.vintage ? t("tooLongField") : null,
    licence: meta.licence.length > META_MAX.licence ? t("tooLongField") : null,
  };
  const metaValid = !metaErrors.name && !metaErrors.source && !metaErrors.vintage && !metaErrors.licence;
  const busy = progress !== null;
  // A projected file (not EPSG:4326) would be stored but never match a GPS point: it is refused here.
  const canSend =
    file !== null && !file.projected && codeProperty !== "" && level !== "" && match !== null && match.matched.length > 0 && chunks.length > 0;

  const send = useMutation({
    mutationFn: async () => {
      const body: BoundaryMeta = {
        name: meta.name.trim(),
        source: meta.source.trim(),
        vintage: meta.vintage.trim(),
        ...(meta.licence.trim() ? { licence: meta.licence.trim() } : {}),
        level: level as AdminLevel,
        codeProperty,
        makeCurrent,
      };
      let setId: string | undefined;
      let attached = 0;
      let sitesReassigned = 0;
      const unmatched: string[] = [];
      setProgress({ done: 0, total: chunks.length });
      for (let i = 0; i < chunks.length; i++) {
        try {
          const r = await importBoundaryChunk(body, chunks[i]!, setId);
          setId = r.boundarySetId;
          attached += r.attached;
          sitesReassigned += r.sitesReassigned;
          unmatched.push(...r.unmatchedCodes);
          setProgress({ done: i + 1, total: chunks.length });
        } catch (e) {
          return { attached, unmatched, sitesReassigned, failed: adminErrorMessage(te, e), done: i, total: chunks.length };
        }
      }
      return { attached, unmatched, sitesReassigned, failed: null, done: chunks.length, total: chunks.length };
    },
    onSuccess: async (r) => {
      setFinal(r);
      setProgress(null);
      await queryClient.invalidateQueries({ queryKey: ["admin", "geo"] });
    },
    onError: () => setProgress(null),
  });

  function submit() {
    setTouched(true);
    if (!metaValid || !canSend) return;
    send.mutate();
  }

  return (
    <ImportCard title={t("boundaries.title")}>
      <p className="small">{t("boundaries.intro")}</p>
      <div className="geo-howto">
        <p className="small">{t("boundaries.shapefile")}</p>
        <pre>
          <code>{t("boundaries.command")}</code>
        </pre>
      </div>
      <FilePicker
        label={t("boundaries.file")}
        help={t("boundaries.fileHelp", { max: toMb(LIMITS.maxFileBytes) })}
        accept=".geojson,.json,application/geo+json,application/json"
        onFile={onFile}
        error={readError}
        disabled={busy || reading}
      />
      {reading ? (
        <p className="small" role="status">
          {t("reading")}
        </p>
      ) : null}

      {file ? (
        <>
          <p className="small" role="status">
            {t("boundaries.read", { name: file.name, total: file.total, valid: file.features.length, size: toMb(file.bytes) })}
          </p>
          {file.skipped.length > 0 ? <Banner tone="warning">{t("boundaries.skipped", { count: file.skipped.length })}</Banner> : null}
          {file.projected ? <Banner tone="danger">{t("boundaries.projected")}</Banner> : null}

          <div className="geo-form-grid">
            <SelectField label={t("boundaries.codeProperty")} value={codeProperty} onChange={(e) => setCodeProperty(e.target.value)}>
              <option value="">{t("choose")}</option>
              {file.properties.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </SelectField>
            <SelectField label={t("boundaries.level")} value={level} onChange={(e) => setLevel(e.target.value as AdminLevel | "")}>
              <option value="">{t("choose")}</option>
              {LEVELS.map((l) => (
                <option key={l} value={l}>
                  {tl(l)}
                </option>
              ))}
            </SelectField>
            <TextField
              label={t("boundaries.name")}
              placeholder={t("boundaries.namePlaceholder")}
              value={meta.name}
              maxLength={META_MAX.name}
              error={touched ? metaErrors.name : null}
              onChange={(e) => setMeta({ ...meta, name: e.target.value })}
            />
            <TextField
              label={t("boundaries.source")}
              placeholder={t("boundaries.sourcePlaceholder")}
              value={meta.source}
              maxLength={META_MAX.source}
              error={touched ? metaErrors.source : null}
              onChange={(e) => setMeta({ ...meta, source: e.target.value })}
            />
            <TextField
              label={t("boundaries.vintage")}
              placeholder={t("boundaries.vintagePlaceholder")}
              value={meta.vintage}
              maxLength={META_MAX.vintage}
              error={touched ? metaErrors.vintage : null}
              onChange={(e) => setMeta({ ...meta, vintage: e.target.value })}
            />
            <TextField
              label={t("boundaries.licence")}
              placeholder={t("boundaries.licencePlaceholder")}
              value={meta.licence}
              maxLength={META_MAX.licence}
              error={touched ? metaErrors.licence : null}
              onChange={(e) => setMeta({ ...meta, licence: e.target.value })}
            />
          </div>
          <CheckField label={t("boundaries.makeCurrent")} checked={makeCurrent} onChange={(e) => setMakeCurrent(e.target.checked)} />

          {codes.isError ? <FormError>{adminErrorMessage(te, codes.error)}</FormError> : null}
          {codes.isFetching && !codes.data ? (
            <p className="small" role="status">
              {t("boundaries.loadingCodes")}
            </p>
          ) : null}
          {match ? (
            <div className="geo-match" role="status">
              <ul>
                <li>{t("boundaries.matched", { count: match.matched.length })}</li>
                <li>{t("boundaries.unmatched", { count: match.unmatched.length })}</li>
                <li>{t("boundaries.missing", { count: match.missing.length, level: level ? tl(level) : "" })}</li>
                {match.withoutCode > 0 ? <li>{t("boundaries.withoutCode", { count: match.withoutCode })}</li> : null}
                {match.duplicates.length > 0 ? <li>{t("boundaries.duplicates", { count: match.duplicates.length })}</li> : null}
              </ul>
              <CodeList title={t("boundaries.unmatchedList", { count: match.unmatched.length })} codes={match.unmatched} />
              <CodeList title={t("boundaries.missingList", { count: match.missing.length })} codes={match.missing} />
              {match.matched.length === 0 ? <FormError>{t("boundaries.nothingMatched")}</FormError> : null}
              <p className="small">{t("boundaries.requests", { count: chunks.length })}</p>
            </div>
          ) : null}

          <div className="geo-actions">
            <Button variant="primary" disabled={busy || !canSend} aria-busy={busy} onClick={submit}>
              {t("boundaries.send")}
            </Button>
          </div>
        </>
      ) : null}

      {progress ? <ImportProgress done={progress.done} total={progress.total} /> : null}
      {final ? (
        <>
          {final.failed ? (
            <FormError>{t("boundaries.partial", { done: final.done, total: final.total, message: final.failed })}</FormError>
          ) : (
            <Banner tone="success">{t("boundaries.done")}</Banner>
          )}
          <ResultCounts
            title={t("resultTitle")}
            items={[
              { label: t("result.attached"), value: final.attached },
              { label: t("result.unmatched"), value: final.unmatched.length },
              { label: t("result.sitesReassigned"), value: final.sitesReassigned },
            ]}
          />
          <CodeList title={t("boundaries.unmatchedList", { count: final.unmatched.length })} codes={final.unmatched} />
        </>
      ) : null}
    </ImportCard>
  );
}
