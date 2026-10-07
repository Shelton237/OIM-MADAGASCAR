import { ApiError } from "@/features/shell/lib/api";

type Translate = (key: string) => string;

const KNOWN = [
  "conflict",
  "last_administrator",
  "forbidden",
  "not_found",
  "validation_failed",
  "weak_password",
  "rate_limited",
  "unauthenticated",
] as const;

/** Maps an API error to a translated message under `adm.errors`. The server stays the authority; this only explains. */
export function adminErrorMessage(t: Translate, error: unknown): string {
  if (error instanceof ApiError && (KNOWN as readonly string[]).includes(error.code)) return t(error.code);
  if (error instanceof ApiError) return t("generic");
  return t("network");
}
