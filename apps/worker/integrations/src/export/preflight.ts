import type { ExportSchedule, PeriodType, ReportPeriod } from "@mdp/shared";
import { DHIS2_OPTION_KEYS, isDhis2Uid, type Dhis2Config } from "./connectors/dhis2";
import { periodMatchesType } from "./periods";
import type { Excluded, ExportPoint, MappingConfig } from "./points";

/**
 * Offline preflight of an export (MDH-06, catalogue docs/mission-dhis2/dhis2/preflight.md, column "hors ligne"). Pure:
 * no database, no network. Runs before every send; a blocking check refuses the live send, a dry run reports the list.
 * Nothing is guessed: a failing check never proposes a replacement identifier, unit or period.
 */

export type PreflightSeverity = "blocking" | "warning" | "info";

export interface PreflightCheck {
  /** Identifier of the catalogue (P-OFF-xx). */
  code: string;
  severity: PreflightSeverity;
  /** Message key of the console catalogue (FR/EN), with its ICU parameters. */
  messageKey: string;
  params: Record<string, string | number>;
  /** English wording, for logs and API clients. */
  message: string;
  /** Objects concerned (identifiers, counts), never a value of the data. */
  detail?: unknown;
}

export interface PreflightResult {
  level: "offline";
  checkedAt: string;
  blocking: number;
  warnings: number;
  checks: PreflightCheck[];
}

export interface PreflightInput {
  period: Pick<ReportPeriod, "start" | "end">;
  /** Period type imposed by the target (connector), if any. */
  periodType?: PeriodType;
  trigger: string;
  schedule: ExportSchedule | null;
  liveEnabled: boolean;
  /** The target serves one project (false: every active project of the country). */
  projectScoped: boolean;
  secretSet: boolean;
  mappings: MappingConfig[];
  points: ExportPoint[];
  excluded: Excluded[];
  /** Values the next full export would delete from the target. */
  toRetract: number;
  /** DHIS2 configuration of the target; absent for other connectors (no identifier rules). */
  dhis2?: Dhis2Config;
  now: Date;
}

/** At most this many objects are listed in a check's detail. */
const DETAIL_MAX = 20;
const KEY = (code: string) => `adm.export.preflight.${code}`;
const FICTITIOUS_PREFIX = "FICT";

function check(code: string, severity: PreflightSeverity, message: string, params: Record<string, string | number> = {}, detail?: unknown): PreflightCheck {
  return { code, severity, messageKey: KEY(code), params, message, ...(detail !== undefined ? { detail } : {}) };
}

export function summarizePreflight(checks: PreflightCheck[], now: Date): PreflightResult {
  return {
    level: "offline",
    checkedAt: now.toISOString(),
    blocking: checks.filter((c) => c.severity === "blocking").length,
    warnings: checks.filter((c) => c.severity === "warning").length,
    checks,
  };
}

/** Catalogue code of a configuration field the connector schema rejected. */
function configCode(path: PropertyKey[]): string {
  const field = String(path[0] ?? "");
  if (field === "username" || field === "authType") return "P-OFF-02";
  if (field === "importStrategy") return "P-OFF-15";
  if (field === "dataSet") return "P-OFF-03";
  if (field === "baseUrl") return "P-OFF-01";
  return "P-OFF-00";
}

/** Preflight of a target whose stored configuration no longer passes the connector schema: every issue blocks. */
export function preflightFromConfigIssues(issues: { path: PropertyKey[]; message: string }[], now: Date): PreflightResult {
  return summarizePreflight(
    issues.map((i) => {
      const field = i.path.map(String).join(".") || "config";
      return check(configCode(i.path), "blocking", `Invalid target configuration (${field}): ${i.message}`, { field }, { field, issue: i.message });
    }),
    now,
  );
}

const countBy = (excluded: Excluded[], reason: Excluded["reason"]) => excluded.filter((e) => e.reason === reason).length;
const firstOf = <T>(values: Iterable<T>) => [...values].slice(0, DETAIL_MAX);

export function preflightOffline(input: PreflightInput): PreflightResult {
  const out: PreflightCheck[] = [];
  const d = input.dhis2;
  const active = input.mappings.filter((m) => m.enabled);

  // P-OFF-02: credentials (the user name of basic authentication is enforced by the configuration schema).
  if (d && !input.secretSet) out.push(check("P-OFF-02", "blocking", "No credential is stored for this target: enter the password or the token"));

  if (d) {
    // P-OFF-03: DHIS2 identifiers (mappings saved before the rule, org units of the geographic reference, data set).
    const invalid = new Map<string, string>();
    for (const m of active) {
      if (!isDhis2Uid(m.targetElement)) invalid.set(`dataElement:${m.targetElement}`, m.targetElement);
      for (const [k, v] of Object.entries(m.targetOptions)) {
        if ((DHIS2_OPTION_KEYS as readonly string[]).includes(k) && !isDhis2Uid(v)) invalid.set(`${k}:${v}`, v);
      }
    }
    for (const p of input.points) if (!isDhis2Uid(p.unit)) invalid.set(`orgUnit:${p.unit}`, p.unit);
    if (d.dataSet !== undefined && !isDhis2Uid(d.dataSet)) invalid.set(`dataSet:${d.dataSet}`, d.dataSet);
    if (invalid.size) {
      out.push(
        check("P-OFF-03", "blocking", `${invalid.size} invalid DHIS2 identifier(s): 11 characters, starting with a letter`, { count: invalid.size, value: [...invalid.values()][0]! }, firstOf(invalid.keys())),
      );
    }

    // P-OFF-04: no option outside categoryOptionCombo / attributeOptionCombo.
    const unknown = new Set(active.flatMap((m) => Object.keys(m.targetOptions).filter((k) => !(DHIS2_OPTION_KEYS as readonly string[]).includes(k))));
    if (unknown.size) out.push(check("P-OFF-04", "blocking", `Unknown mapping option(s): ${[...unknown].join(", ")}`, { key: [...unknown][0]!, count: unknown.size }, firstOf(unknown)));
  }

  // P-OFF-05: two source values on one target data point (neither is sent).
  const conflicts = countBy(input.excluded, "target_conflict");
  if (conflicts) out.push(check("P-OFF-05", "blocking", `${conflicts} value(s) would land on a data point already used by another mapping`, { count: conflicts }));

  // P-OFF-06 / P-OFF-07: period of the target.
  if (input.periodType && !periodMatchesType(input.period, input.periodType)) {
    out.push(
      check("P-OFF-06", "blocking", `The period ${input.period.start} to ${input.period.end} is not exactly one ${input.periodType} period`, {
        start: input.period.start,
        end: input.period.end,
        periodType: input.periodType,
      }),
    );
  }
  if (input.trigger === "scheduled" && input.schedule && input.periodType && input.schedule.periodType !== input.periodType) {
    out.push(
      check("P-OFF-07", "blocking", `The schedule exports ${input.schedule.periodType} periods but the target expects ${input.periodType} periods`, {
        schedulePeriodType: input.schedule.periodType,
        periodType: input.periodType,
      }),
    );
  }

  // P-OFF-09: a live send needs the target validated.
  if (!input.liveEnabled) out.push(check("P-OFF-09", "blocking", "Live transmission is not enabled for this target: only dry runs are possible"));

  // P-OFF-10 / P-OFF-11 / P-OFF-12: what will not be transmitted.
  const noMapping = new Set(input.excluded.filter((e) => e.reason === "no_mapping").map((e) => e.indicatorCode));
  if (noMapping.size) out.push(check("P-OFF-10", "warning", `${noMapping.size} indicator(s) are not mapped and will not be transmitted`, { count: noMapping.size }, firstOf(noMapping)));
  const unmapped = new Set(input.excluded.filter((e) => e.reason === "unit_not_mapped").map((e) => e.unitCode));
  if (unmapped.size) {
    const all = input.points.length === 0;
    out.push(
      check("P-OFF-11", all ? "blocking" : "warning", `${unmapped.size} unit(s) have no DHIS2 identifier: their values will not be transmitted`, { count: unmapped.size }, firstOf(unmapped)),
    );
  }
  const suppressed = countBy(input.excluded, "suppressed");
  if (suppressed) out.push(check("P-OFF-12", "info", `${suppressed} small-cell value(s) are hidden and will not be transmitted`, { count: suppressed }));

  // P-OFF-13 / P-OFF-14: remote deletion only with a recorded decision (EXT-08).
  if (d?.retractRemoved) {
    if (!d.retractDecisionRef && input.toRetract > 0) {
      out.push(
        check("P-OFF-13", "blocking", `${input.toRetract} value(s) already sent would be deleted from DHIS2, and no deletion decision (EXT-08) is recorded on the target`, {
          count: input.toRetract,
        }),
      );
    } else if (!d.retractDecisionRef) {
      out.push(check("P-OFF-13", "warning", "Remote deletion is enabled without a deletion decision reference (EXT-08): a pending deletion will block the send"));
    } else if (input.toRetract > 0) {
      out.push(check("P-OFF-14", "warning", `${input.toRetract} value(s) already sent will be deleted from DHIS2 (decision ${d.retractDecisionRef})`, { count: input.toRetract, decision: d.retractDecisionRef }));
    }
  }

  // P-OFF-17: a target shared by every project cannot tell two projects apart in DHIS2 (AUD-04, detection pending).
  if (d && !input.projectScoped) out.push(check("P-OFF-17", "warning", "The target serves every project of the country: two projects could write the same DHIS2 value"));

  // P-OFF-18: values DHIS2 may not read (exponent notation).
  const odd = input.points.filter((p) => !Number.isFinite(p.value) || /e/i.test(String(p.value)));
  if (odd.length) out.push(check("P-OFF-18", "warning", `${odd.length} value(s) would be written in exponent notation`, { count: odd.length }, firstOf(new Set(odd.map((p) => p.indicatorCode)))));

  // P-OFF-19: large sends are split.
  if (d && input.points.length > d.maxValuesPerRequest) {
    const requests = Math.ceil(input.points.length / d.maxValuesPerRequest);
    out.push(check("P-OFF-19", "info", `Large send (${input.points.length} values): it will be split into ${requests} requests`, { count: input.points.length, requests }));
  }

  // P-OFF-20: fictitious identifiers (template prefix FICT) only towards a target declared fictitious.
  if (d && d.instance !== "fictitious") {
    const fict = new Set<string>();
    for (const m of active) {
      if (m.targetElement.startsWith(FICTITIOUS_PREFIX)) fict.add(m.targetElement);
      for (const v of Object.values(m.targetOptions)) if (v.startsWith(FICTITIOUS_PREFIX)) fict.add(v);
    }
    for (const p of input.points) if (p.unit.startsWith(FICTITIOUS_PREFIX)) fict.add(p.unit);
    if (d.dataSet?.startsWith(FICTITIOUS_PREFIX)) fict.add(d.dataSet);
    if (fict.size) out.push(check("P-OFF-20", "blocking", `${fict.size} fictitious identifier(s) (prefix FICT) cannot be sent to a real instance`, { count: fict.size }, firstOf(fict)));
  }

  return summarizePreflight(out, input.now);
}

/** Short reason of a refusal by the preflight, for the job error. */
export function preflightRefusal(result: PreflightResult): string {
  const codes = [...new Set(result.checks.filter((c) => c.severity === "blocking").map((c) => c.code))];
  return `Preflight: ${result.blocking} blocking check(s) (${codes.join(", ")}): nothing was sent`;
}
