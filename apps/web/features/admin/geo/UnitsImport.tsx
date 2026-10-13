"use client";

import { useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { AdminLevel } from "@mdp/shared";
import { Button } from "@/features/shell/ui/Button";
import { FormError, SelectField } from "@/features/shell/ui/Fields";
import { Banner } from "@/features/shell/ui/Tags";
import { adminErrorMessage } from "../errors";
import { importUnitRows, type UnitImportResult } from "./api";
import { parseCsv, type CsvTable } from "./csv";
import {
  LEVELS, LIMITS, UNIT_FIELDS, buildUnitsFromCsv, buildUnitsFromJson, chunkUnits, guessUnitMapping, readCsvText, toApiUnitRows,
  type RowIssue, type UnitBuild, type UnitDraft, type UnitMapping,
} from "./import-model";
import { ColumnMapping, CsvPreview, FilePicker, ImportCard, ImportProgress, IssueList, ResultCounts, serverIssue } from "./ImportParts";

interface Loaded {
  name: string;
  kind: "csv" | "json";
  table: CsvTable | null;
  json: UnitBuild | null;
  legacyEncoding: boolean;
}

interface Outcome {
  created: number;
  updated: number;
  unchanged: number;
  aliasesAdded: number;
  issues: RowIssue[];
}

/** Maps the 1-based row numbers of the server's errors back to the source lines of the rows that were sent. */
function outcomeOf(results: { sent: UnitDraft[]; result: UnitImportResult }[]): Outcome {
  const out: Outcome = { created: 0, updated: 0, unchanged: 0, aliasesAdded: 0, issues: [] };
  for (const { sent, result } of results) {
    out.created += result.created;
    out.updated += result.updated;
    out.unchanged += result.unchanged ?? 0;
    out.aliasesAdded += result.aliasesAdded;
    for (const e of result.errors) out.issues.push(serverIssue(sent[e.row - 1]?.line ?? e.row, e.message));
  }
  out.issues.sort((a, b) => a.line - b.line);
  return out;
}

/** Import of administrative units from CSV (with a column mapping) or JSON in the API format (R-GEO-1). */
export function UnitsImport() {
  const t = useTranslations("adm.geoImport");
  const tl = useTranslations("adm.geo.level");
  const te = useTranslations("adm.errors");
  const queryClient = useQueryClient();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [mapping, setMapping] = useState<UnitMapping | null>(null);
  const [fixedLevel, setFixedLevel] = useState<AdminLevel | "">("");
  const [dry, setDry] = useState<{ rows: UnitDraft[]; outcome: Outcome } | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [final, setFinal] = useState<{ outcome: Outcome; rejected: number; failed: string | null } | null>(null);

  const build: UnitBuild | null = useMemo(() => {
    if (!loaded) return null;
    if (loaded.kind === "json") return loaded.json;
    if (!loaded.table || !mapping) return null;
    return buildUnitsFromCsv(loaded.table, mapping, mapping.level >= 0 ? null : fixedLevel || null);
  }, [loaded, mapping, fixedLevel]);

  const needsLevel = loaded?.kind === "csv" && mapping !== null && mapping.level < 0 && !fixedLevel;
  const needsName = loaded?.kind === "csv" && mapping !== null && mapping.name < 0;
  const tooMany = (build?.rows.length ?? 0) > LIMITS.unitRowsPerRequest;
  const dryIsCurrent = dry !== null && build !== null && dry.rows === build.rows;
  const busy = progress !== null;

  async function onFile(file: File) {
    setReadError(null);
    setDry(null);
    setFinal(null);
    setLoaded(null);
    try {
      const { text, legacyEncoding } = await readCsvText(file);
      const looksJson = /\.json$/i.test(file.name) || /^\s*[[{]/.test(text);
      if (looksJson) {
        let data: unknown;
        try {
          data = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
        } catch {
          setReadError(t("units.notJson"));
          return;
        }
        try {
          setLoaded({ name: file.name, kind: "json", table: null, json: buildUnitsFromJson(data), legacyEncoding: false });
        } catch {
          setReadError(t("units.jsonShape"));
        }
        return;
      }
      const table = parseCsv(text);
      if (table.rows.length === 0) {
        setReadError(t("noRows"));
        return;
      }
      setMapping(guessUnitMapping(table.headers));
      setFixedLevel("");
      setLoaded({ name: file.name, kind: "csv", table, json: null, legacyEncoding });
    } catch {
      setReadError(t("readFailed"));
    }
  }

  const check = useMutation({
    mutationFn: async (rows: UnitDraft[]) => ({ rows, result: await importUnitRows(toApiUnitRows(rows), true) }),
    onSuccess: ({ rows, result }) => setDry({ rows, outcome: outcomeOf([{ sent: rows, result }]) }),
  });

  const apply = useMutation({
    mutationFn: async (rows: UnitDraft[]) => {
      const chunks = chunkUnits(rows);
      const results: { sent: UnitDraft[]; result: UnitImportResult }[] = [];
      setProgress({ done: 0, total: rows.length });
      let done = 0;
      try {
        for (const chunk of chunks) {
          results.push({ sent: chunk, result: await importUnitRows(toApiUnitRows(chunk), false) });
          done += chunk.length;
          setProgress({ done, total: rows.length });
        }
        return { outcome: outcomeOf(results), failed: null as string | null };
      } catch (e) {
        return { outcome: outcomeOf(results), failed: adminErrorMessage(te, e) };
      }
    },
    onSuccess: async ({ outcome, failed }) => {
      setFinal({ outcome, rejected: build?.rejected ?? 0, failed });
      setDry(null);
      setProgress(null);
      await queryClient.invalidateQueries({ queryKey: ["admin", "geo"] });
    },
    onError: () => setProgress(null),
  });

  const fieldLabel = (f: (typeof UNIT_FIELDS)[number]) => t(`units.field.${f}`);

  return (
    <ImportCard title={t("units.title")}>
      <p className="small">{t("units.intro")}</p>
      <FilePicker label={t("units.file")} help={t("units.fileHelp")} accept=".csv,.txt,.json,text/csv,application/json" onFile={onFile} error={readError} disabled={busy} />

      {loaded ? (
        <>
          <p className="small">
            {loaded.kind === "csv"
              ? t("units.readCsv", { name: loaded.name, count: loaded.table?.rows.length ?? 0, separator: loaded.table?.delimiter === "\t" ? t("tab") : (loaded.table?.delimiter ?? ",") })
              : t("units.readJson", { name: loaded.name, count: (loaded.json?.rows.length ?? 0) + (loaded.json?.rejected ?? 0) })}
          </p>
          {loaded.legacyEncoding ? <Banner tone="warning">{t("legacyEncoding")}</Banner> : null}
          {loaded.table?.unterminatedQuoteLine ? <Banner tone="warning">{t("unterminatedQuote", { line: loaded.table.unterminatedQuoteLine })}</Banner> : null}
          {loaded.kind === "csv" && loaded.table && mapping ? (
            <>
              <CsvPreview table={loaded.table} />
              <ColumnMapping
                fields={UNIT_FIELDS}
                headers={loaded.table.headers}
                mapping={mapping}
                label={fieldLabel}
                required={["name"]}
                onChange={(m) => {
                  setMapping(m);
                  setDry(null);
                }}
              />
              {mapping.level < 0 ? (
                <SelectField
                  label={t("units.fixedLevel")}
                  help={t("units.fixedLevelHelp")}
                  value={fixedLevel}
                  error={needsLevel ? t("units.levelRequired") : null}
                  onChange={(e) => {
                    setFixedLevel(e.target.value as AdminLevel | "");
                    setDry(null);
                  }}
                >
                  <option value="">{t("choose")}</option>
                  {LEVELS.map((l) => (
                    <option key={l} value={l}>
                      {tl(l)}
                    </option>
                  ))}
                </SelectField>
              ) : null}
              {mapping.code < 0 ? <Banner tone="warning">{t("units.noCodeColumn")}</Banner> : null}
              {needsName ? <FormError>{t("units.nameRequired")}</FormError> : null}
            </>
          ) : null}

          {build && !needsLevel && !needsName ? (
            <>
              <p className="small" role="status">
                {t("units.ready", { valid: build.rows.length, rejected: build.rejected })}
              </p>
              <IssueList issues={build.issues} title={t("issuesTitle", { count: build.rejected })} />
              {tooMany ? <FormError>{t("units.tooMany", { max: LIMITS.unitRowsPerRequest })}</FormError> : null}
              <div className="geo-actions">
                <Button disabled={busy || check.isPending || build.rows.length === 0 || tooMany} aria-busy={check.isPending} onClick={() => check.mutate(build.rows)}>
                  {t("dryRun")}
                </Button>
                <Button
                  variant="primary"
                  disabled={busy || !dryIsCurrent || build.rows.length === 0 || tooMany}
                  aria-busy={busy}
                  onClick={() => apply.mutate(build.rows)}
                >
                  {t("units.confirm", { count: build.rows.length })}
                </Button>
              </div>
              <p className="small">{t("dryRunHelp")}</p>
              {check.isError ? <FormError>{adminErrorMessage(te, check.error)}</FormError> : null}
              {dryIsCurrent ? (
                <>
                  <ResultCounts
                    title={t("dryRunTitle")}
                    items={[
                      { label: t("result.created"), value: dry.outcome.created },
                      { label: t("result.updated"), value: dry.outcome.updated },
                      { label: t("result.unchanged"), value: dry.outcome.unchanged },
                      { label: t("result.skipped"), value: dry.outcome.issues.length + build.rejected },
                      { label: t("result.aliases"), value: dry.outcome.aliasesAdded },
                    ]}
                  />
                  <IssueList issues={dry.outcome.issues} title={t("serverIssuesTitle", { count: dry.outcome.issues.length })} />
                </>
              ) : null}
            </>
          ) : null}
        </>
      ) : null}

      {progress ? <ImportProgress done={progress.done} total={progress.total} /> : null}
      {final ? (
        <>
          {final.failed ? <FormError>{t("units.partial", { message: final.failed })}</FormError> : <Banner tone="success">{t("units.done")}</Banner>}
          <ResultCounts
            title={t("resultTitle")}
            items={[
              { label: t("result.created"), value: final.outcome.created },
              { label: t("result.updated"), value: final.outcome.updated },
              { label: t("result.unchanged"), value: final.outcome.unchanged },
              { label: t("result.skipped"), value: final.outcome.issues.length + final.rejected },
              { label: t("result.aliases"), value: final.outcome.aliasesAdded },
            ]}
          />
          <IssueList issues={final.outcome.issues} title={t("serverIssuesTitle", { count: final.outcome.issues.length })} />
        </>
      ) : null}
    </ImportCard>
  );
}
