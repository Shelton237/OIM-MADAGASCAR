import { ApiError } from "@/features/shell/lib/api";

type Translate = (key: string) => string;

/**
 * Messages of the outbound-URL rules (ADR-0022) under `privacy.outbound`: a secret bound to a server origin
 * (`credentials_required`) and a URL refused by the guard (`outbound_refused`). Null for any other error.
 */
export function outboundErrorMessage(t: Translate, error: unknown, secretKind: "token" | "secret" = "secret"): string | null {
  if (!(error instanceof ApiError)) return null;
  if (error.code === "credentials_required") return t(secretKind === "token" ? "tokenRequired" : "secretRequired");
  if (error.code === "outbound_refused") return t("refused");
  return null;
}

/** Scheme, host and port of a URL typed in a form; null while it is not a valid URL. */
export function originOfUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}
