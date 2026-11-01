export type ErrorCode =
  | "bad_request"
  | "validation_failed"
  | "unauthenticated"
  | "invalid_credentials"
  | "password_change_required"
  | "mfa_required"
  | "mfa_enrolment_required"
  | "invalid_mfa_code"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "invalid_transition"
  | "last_administrator"
  | "weak_password"
  | "rate_limited"
  | "not_implemented"
  | "internal";

const STATUS: Record<ErrorCode, number> = {
  bad_request: 400,
  validation_failed: 422,
  unauthenticated: 401,
  invalid_credentials: 401,
  password_change_required: 403,
  mfa_required: 403,
  mfa_enrolment_required: 403,
  invalid_mfa_code: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  invalid_transition: 409,
  last_administrator: 409,
  weak_password: 422,
  rate_limited: 429,
  not_implemented: 501,
  internal: 500,
};

/** Error with a stable machine-readable code, safe to serialise to API clients. */
export class ServiceError extends Error {
  readonly status: number;
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
    readonly headers?: Record<string, string>,
  ) {
    super(message);
    this.name = "ServiceError";
    this.status = STATUS[code];
  }
}

export function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return e?.code === "23505" || e?.cause?.code === "23505";
}
