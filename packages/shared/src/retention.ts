import { z } from "zod";
import { getDataProtectionEnv } from "./env";

/**
 * Retention and minimisation of personal data (R-NF-14, R-NF-15, law 2014-038; ADR-0022, ADR-0027). One policy per
 * project; a project without its own policy uses the defaults returned by `retentionDefaults()`, which the data
 * controller (OIM) has to confirm or replace project by project (`isDefault` in the API).
 */

export interface RetentionPolicy {
  /** Raw payload of a superseded revision or of a submission deleted in KoBo: erased after N days. */
  supersededPayloadDays: number;
  /** Every raw payload older than N months is minimised; null keeps it. */
  rawPayloadMonths: number | null;
  /** AI payload logs: deleted after N days. */
  aiLogDays: number;
  /** Sent or failed notifications: deleted after N days. */
  notificationDays: number;
}

/**
 * Built-in defaults. `rawPayloadMonths` is the code default (24 months, ADR-0027); the deployment overrides it with
 * `RETENTION_RAW_PAYLOAD_MONTHS_DEFAULT` (0 = keep), see `retentionDefaults()`.
 */
export const RETENTION_DEFAULTS: RetentionPolicy = {
  supersededPayloadDays: 180,
  rawPayloadMonths: 24,
  aiLogDays: 365,
  notificationDays: 90,
};

/** Defaults in force for this deployment: the built-in values with the environment's raw-payload delay (0 = keep). */
export function retentionDefaults(env: Record<string, string | undefined> = process.env): RetentionPolicy {
  const months = getDataProtectionEnv(env).RETENTION_RAW_PAYLOAD_MONTHS_DEFAULT;
  return { ...RETENTION_DEFAULTS, rawPayloadMonths: months === 0 ? null : months };
}

export const RETENTION_LIMITS = {
  supersededPayloadDays: [1, 3650],
  rawPayloadMonths: [1, 240],
  aiLogDays: [1, 3650],
  notificationDays: [1, 3650],
} as const;

const days = (k: keyof typeof RETENTION_LIMITS) => z.number().int().min(RETENTION_LIMITS[k][0]).max(RETENTION_LIMITS[k][1]);

export const retentionPolicyInputSchema = z
  .object({
    projectId: z.uuid(),
    supersededPayloadDays: days("supersededPayloadDays").optional(),
    rawPayloadMonths: days("rawPayloadMonths").nullable().optional(),
    aiLogDays: days("aiLogDays").optional(),
    notificationDays: days("notificationDays").optional(),
  })
  .strict();
export type RetentionPolicyInput = z.infer<typeof retentionPolicyInputSchema>;

/** One KoBo submission, by its `_uuid` (any revision) or its numeric `_id`. */
export const submissionRefSchema = z
  .object({
    koboUuid: z.uuid().optional(),
    koboId: z.coerce.number().int().positive().optional(),
  })
  .strict()
  .refine((v) => (v.koboUuid === undefined) !== (v.koboId === undefined), "Give exactly one of koboUuid or koboId");
export type SubmissionRef = z.infer<typeof submissionRefSchema>;

export const eraseSubmissionInputSchema = z
  .object({
    koboUuid: z.uuid().optional(),
    koboId: z.number().int().positive().optional(),
    /** Why the data is erased (request reference): kept in the audit log, never personal data itself. */
    reason: z.string().trim().min(3).max(300),
  })
  .strict()
  .refine((v) => (v.koboUuid === undefined) !== (v.koboId === undefined), "Give exactly one of koboUuid or koboId");
export type EraseSubmissionInput = z.infer<typeof eraseSubmissionInputSchema>;
