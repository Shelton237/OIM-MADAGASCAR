import { ApiError } from "@/features/shell/lib/api";

type Translate = (key: string) => string;

const KNOWN = ["conflict", "forbidden", "not_found", "validation_failed", "invalid_transition", "unauthenticated", "rate_limited"] as const;

function reasonOf(error: ApiError): string | undefined {
  const details = error.details as { reason?: string } | undefined;
  return details?.reason;
}

/** Maps an API error to a message under `val.errors` (docs/api/workflow.md, errors). */
export function workflowErrorMessage(t: Translate, error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "conflict" && reasonOf(error) === "unresolved_threads") return t("open_threads");
    // Four-eyes rule (ADR-0025): the submitter of the batch may not perform its next transition.
    if (error.code === "forbidden" && reasonOf(error) === "four_eyes") return t("four_eyes");
    if (error.code === "forbidden" && reasonOf(error) === "regional_mode") return t("regional_mode");
    if (error.code === "validation_failed" && /reason/i.test(error.message)) return t("reason_required");
    if ((KNOWN as readonly string[]).includes(error.code)) return t(error.code);
    return t("generic");
  }
  return t("network");
}

/** The batch changed since it was read (optimistic locking): refresh instead of retrying blindly. */
export function isConflict(error: unknown): boolean {
  return error instanceof ApiError && error.code === "conflict" && reasonOf(error) === "version_mismatch";
}
