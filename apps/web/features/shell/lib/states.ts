import { DATASET_STATES, isProvisionalState, type DatasetState } from "@mdp/shared";

/**
 * Data states of the validation workflow (SRS 6.2). The identifiers come from `@mdp/shared`
 * (backend-core), never redefined here; this module only adds the presentation (label key, glyph).
 */
export const DATA_STATES = DATASET_STATES;
export type DataState = DatasetState;
export { isProvisionalState };

export function isDataState(value: unknown): value is DataState {
  return typeof value === "string" && (DATA_STATES as readonly string[]).includes(value);
}

/** Translation key (under `state`) of each state. */
export const STATE_LABEL_KEY: Record<DataState, "ingested" | "provisional" | "underReview" | "regionalReview" | "validated" | "published" | "rejected"> = {
  ingested: "ingested",
  provisional: "provisional",
  under_review: "underReview",
  regional_review: "regionalReview",
  validated: "validated",
  published: "published",
  rejected: "rejected",
};

/** Glyph per state, distinct for grey-scale printing (00-design-system.md 5.5, R-NF-20). */
export const STATE_GLYPH: Record<DataState, string> = {
  ingested: "○", // empty circle
  provisional: "◐", // half circle
  under_review: "◆", // diamond
  regional_review: "◈", // diamond with dot (regional level, ADR-0025)
  validated: "✓", // check
  published: "✔", // heavy check
  rejected: "✕", // cross
};
