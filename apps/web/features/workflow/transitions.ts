import type { DataState } from "@/features/shell/lib/states";

/**
 * Named workflow actions, derived from the (from, to) pair of a transition (docs/design/04-validation.md 4.1; ADR-0025 for
 * `forward`, the mission-level approval that passes a batch to the regional level).
 */
export type ActionName = "release" | "submit" | "forward" | "validate" | "reject" | "restore" | "publish" | "reopen";

export function actionFor(from: DataState, to: DataState): ActionName | null {
  if (from === "ingested" && to === "provisional") return "release";
  if (from === "provisional" && to === "under_review") return "submit";
  if (from === "under_review" && to === "regional_review") return "forward";
  if ((from === "under_review" || from === "regional_review") && to === "validated") return "validate";
  if ((from === "under_review" || from === "regional_review") && to === "rejected") return "reject";
  if (from === "rejected" && to === "provisional") return "restore";
  if (from === "validated" && to === "published") return "publish";
  if ((from === "validated" || from === "published" || from === "regional_review") && to === "under_review") return "reopen";
  return null;
}

/** Actions that open a confirmation dialog first; submitting to HQ is the only direct one. */
export function needsConfirmation(action: ActionName): boolean {
  return action !== "submit";
}

export type WaitReason = "waitCountry" | "waitHq" | "waitRegional" | "waitPublish" | "locked" | "none";

/** Why nothing is offered to the user in a given state (the buttons stay visible with this reason). */
export function waitReasonFor(state: DataState): WaitReason {
  switch (state) {
    case "ingested":
    case "provisional":
    case "rejected":
      return "waitCountry";
    case "under_review":
      return "waitHq";
    case "regional_review":
      return "waitRegional";
    case "validated":
      return "waitPublish";
    default:
      return "locked";
  }
}

export const REJECTION_REASONS = ["incomplete", "inconsistent", "location", "duplicate", "other"] as const;
export type RejectionReason = (typeof REJECTION_REASONS)[number];
