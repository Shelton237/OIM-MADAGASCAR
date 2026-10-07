import { ServiceError, type ErrorCode } from "@mdp/db";

/**
 * ServiceError whose public `code` is specific to this area while the HTTP status comes from a core code
 * (for instance 422 for "state_not_exportable"). Keeps the core ErrorCode union untouched.
 */
export function fail(code: string, base: ErrorCode, message: string, details?: unknown): ServiceError {
  const err = new ServiceError(base, message, details);
  Object.defineProperty(err, "code", { value: code, enumerable: true });
  return err;
}

export const notFound = (what: string) => new ServiceError("not_found", `${what} not found`);
