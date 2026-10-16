import { normalisationConfigSchema, type NormalisationConfig, type QualityRule } from "@mdp/shared";
import type { DerivedSchema } from "./derive";
import { NORMALISATION_PRESETS, type NormalisationPreset } from "./presets/normalisation-presets";

/**
 * Proposes a `normalisation` configuration for a form from its derived schema, by recognising the questionnaire from
 * the question names listed in the preset table (`presets/normalisation-presets.ts`). Pure: no database, no
 * network. The proposal is a starting point the administrator reviews in the console; nothing in it is guessed from
 * data, only from the questionnaire structure.
 */

export interface PresetProposal {
  key: string;
  label: { fr: string; en: string };
  normalisation: NormalisationConfig;
  /** Question names of the preset that the questionnaire does not have (roles or attributes left empty). */
  unresolved: string[];
  /** How many optional hint questions were found, out of how many the preset lists. */
  hints: { found: number; total: number };
}

const FN_RE = /^(count|first|sum)\(\s*([^()]+?)\s*\)$/;

/** name -> paths of the questions, groups and repeats bearing that name (a path is its own name too). */
function indexNames(schema: DerivedSchema): Map<string, string[]> {
  const byName = new Map<string, string[]>();
  for (const f of schema.fields) {
    byName.set(f.name, [...(byName.get(f.name) ?? []), f.path]);
    if (f.path !== f.name) byName.set(f.path, [f.path]);
  }
  return byName;
}

/** Path of a unique question with that name, or the name itself when it is already a path; null when absent or ambiguous. */
function resolveName(byName: Map<string, string[]>, name: string): string | null {
  const paths = byName.get(name.trim());
  return paths && paths.length === 1 ? (paths[0] as string) : null;
}

/** Resolves a bare name or a `fn(a, b, ...)` expression; null when any name is missing. */
export function resolveExpression(byName: Map<string, string[]>, expression: string): string | null {
  const fn = FN_RE.exec(expression.trim());
  if (!fn) return resolveName(byName, expression);
  const args = (fn[2] as string).split(",").map((a) => a.trim()).filter(Boolean);
  const resolved = args.map((a) => resolveName(byName, a));
  if (!args.length || resolved.some((r) => r === null)) return null;
  return `${fn[1]}(${resolved.join(", ")})`;
}

function namesOf(expression: string): string[] {
  const fn = FN_RE.exec(expression.trim());
  return fn ? (fn[2] as string).split(",").map((a) => a.trim()).filter(Boolean) : [expression.trim()];
}

/** Presets whose required questions all exist in the schema. */
export function matchingPresets(schema: DerivedSchema, presets: readonly NormalisationPreset[] = NORMALISATION_PRESETS): NormalisationPreset[] {
  const byName = indexNames(schema);
  return presets.filter((p) => p.requires.every((n) => resolveName(byName, n) !== null));
}

export function applyPreset(schema: DerivedSchema, preset: NormalisationPreset): PresetProposal {
  const byName = indexNames(schema);
  const unresolved = new Set<string>();
  const pick = (candidates: string[] | undefined): string | undefined => {
    if (!candidates?.length) return undefined;
    for (const c of candidates) {
      const r = resolveExpression(byName, c);
      if (r) return r;
    }
    for (const c of candidates) for (const n of namesOf(c)) unresolved.add(n);
    return undefined;
  };
  const place: NonNullable<NormalisationConfig["place"]> = {};
  const region = pick(preset.roles.region);
  const district = pick(preset.roles.district);
  const commune = pick(preset.roles.commune);
  const label = pick(preset.roles.label);
  const site = pick(preset.roles.site);
  const geopoint = pick(preset.roles.geopoint);
  if (region) place.regionField = region;
  if (district) place.districtField = district;
  if (commune) place.communeField = commune;
  if (label) place.labelField = label;
  if (site) place.siteField = site;
  if (geopoint) place.geopointField = geopoint;

  const attributes: Record<string, string> = {};
  for (const [name, candidates] of Object.entries(preset.attributes)) {
    const r = pick(candidates);
    if (r) attributes[name] = r;
  }
  const breakdowns: Record<string, Record<string, string>> = {};
  for (const [dimension, categories] of Object.entries(preset.breakdowns ?? {})) {
    const out: Record<string, string> = {};
    for (const [category, expression] of Object.entries(categories)) {
      const r = pick([expression]);
      if (r) out[category] = r;
    }
    if (Object.keys(out).length) breakdowns[dimension] = out;
  }
  const countField = pick(preset.countField ? [preset.countField] : undefined);
  const timeField = pick(preset.roles.time);
  const resolvedList = (names: string[] | undefined): string[] | undefined =>
    names === undefined ? undefined : names.map((n) => pick([n])).filter((x): x is string => !!x);
  const rules: QualityRule[] = [];
  for (const rule of preset.rules ?? []) {
    const field = pick([rule.field]);
    if (field) rules.push({ ...rule, field });
  }
  const requiredFields = resolvedList(preset.requiredFields);

  const normalisation = normalisationConfigSchema.parse({
    time: timeField ? { field: timeField } : {},
    place,
    subject: { kind: preset.subjectKind, ...(countField ? { countField } : {}), attributes, breakdowns },
    // Bare names, matched at any depth, so that a question moved into another group stays excluded (R-NF-15).
    excludeFields: [...new Set(preset.excludeFields)],
    ...(preset.geopointPrecision !== undefined ? { geopointPrecision: preset.geopointPrecision } : {}),
    ...(requiredFields !== undefined ? { requiredFields } : {}),
    duplicateKey: resolvedList(preset.duplicateKey) ?? [],
    rules,
  });
  const hintsTotal = preset.hints?.length ?? 0;
  const hintsFound = (preset.hints ?? []).filter((h) => resolveName(byName, h) !== null).length;
  return { key: preset.key, label: preset.label, normalisation, unresolved: [...unresolved].sort(), hints: { found: hintsFound, total: hintsTotal } };
}

/**
 * Best proposal for a schema: among the presets whose required questions exist, the one with the most hints found
 * (then the first in the table); null when no preset matches.
 */
export function proposeNormalisation(schema: DerivedSchema, presets: readonly NormalisationPreset[] = NORMALISATION_PRESETS): PresetProposal | null {
  const candidates = matchingPresets(schema, presets).map((p) => applyPreset(schema, p));
  if (!candidates.length) return null;
  candidates.sort((a, b) => b.hints.found - a.hints.found);
  return candidates[0] as PresetProposal;
}

export { NORMALISATION_PRESETS, type NormalisationPreset };
