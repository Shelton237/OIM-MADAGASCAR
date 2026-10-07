import { z } from "zod";

/** Administrator-configurable authentication policy (R-AC-4, R-AC-5). */
export const authPolicySchema = z.object({
  passwordMinLength: z.number().int().min(8).max(128).default(12),
  passwordRequireUpper: z.boolean().default(true),
  passwordRequireLower: z.boolean().default(true),
  passwordRequireDigit: z.boolean().default(true),
  passwordRequireSymbol: z.boolean().default(true),
  /** 0 disables password expiry. */
  passwordMaxAgeDays: z.number().int().min(0).max(3650).default(0),
  lockoutThreshold: z.number().int().min(1).max(100).default(5),
  lockoutMinutes: z.number().int().min(1).max(10080).default(15),
  sessionIdleMinutes: z.number().int().min(1).max(10080).default(30),
  sessionAbsoluteHours: z.number().int().min(1).max(720).default(12),
  /** MFA-ready flag; the second factor itself is not implemented yet. */
  mfaRequired: z.boolean().default(false),
});
export type AuthPolicy = z.infer<typeof authPolicySchema>;
export const DEFAULT_AUTH_POLICY: AuthPolicy = authPolicySchema.parse({});

export type PasswordIssue = "too_short" | "too_long" | "no_upper" | "no_lower" | "no_digit" | "no_symbol" | "contains_identity";

export function checkPassword(password: string, policy: AuthPolicy, identity: { email?: string } = {}): PasswordIssue[] {
  const issues: PasswordIssue[] = [];
  if (password.length < policy.passwordMinLength) issues.push("too_short");
  if (password.length > 256) issues.push("too_long");
  if (policy.passwordRequireUpper && !/\p{Lu}/u.test(password)) issues.push("no_upper");
  if (policy.passwordRequireLower && !/\p{Ll}/u.test(password)) issues.push("no_lower");
  if (policy.passwordRequireDigit && !/\p{Nd}/u.test(password)) issues.push("no_digit");
  if (policy.passwordRequireSymbol && !/[^\p{L}\p{Nd}]/u.test(password)) issues.push("no_symbol");
  const local = identity.email?.split("@")[0]?.toLowerCase();
  if (local && local.length >= 4 && password.toLowerCase().includes(local)) issues.push("contains_identity");
  return issues;
}
