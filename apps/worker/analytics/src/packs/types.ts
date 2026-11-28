import type { IndicatorDefinition, LocalizedText } from "@mdp/shared";
import type { MapSettings, SitePagesConfig } from "../contract";

export interface PackIndicator {
  code: string;
  /** Role of the pack whose form the indicator reads. */
  form: string;
  name: LocalizedText;
  unit?: LocalizedText;
  description?: LocalizedText;
  /** A stored definition, with question names in place of record keys (names starting with `_` are computed fields). */
  definition: IndicatorDefinition;
  classification?: { method: "quantile" | "equal"; classes: number };
  display?: Record<string, unknown>;
  /** Question whose answer list gives the labels of the categories and, for a short list, their order. */
  choicesOf?: string;
}

export interface IndicatorPack {
  key: string;
  label: LocalizedText;
  /** Role -> how the form is named on screen and the questions that recognise its questionnaire (at any depth). */
  forms: Record<string, { label: LocalizedText; shortName: string; requires: string[] }>;
  indicators: PackIndicator[];
  /** Monitoring point pages: indicator codes per role, kept only for the indicators present in the project. */
  sitePages?: Pick<SitePagesConfig, "entries" | "exits" | "observed" | "origin" | "destination" | "transport" | "sex" | "ageBands" | "tables">;
  map?: MapSettings;
}
