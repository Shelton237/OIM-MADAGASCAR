import type { ZodType } from "zod";
import type { PeriodType } from "@mdp/shared";
import type { FetchLike } from "../../urls";
import type { ExportPoint } from "../points";

/**
 * Connector plug-in contract (R-IO-1, R-IO-2). The export layer knows nothing about DHIS2: a connector turns mapped
 * points into a payload, sends it, and reports the outcome. New targets (MIDAS...) add a file implementing this
 * interface and one line in the registry.
 */

export interface SendContext<C> {
  config: C;
  /** Decrypted credential, only available while sending. Never logged, never stored in a payload. */
  secret: string | null;
  fetch: FetchLike;
  dryRun: boolean;
}

export interface SendResult {
  ok: boolean;
  /** Transient failure worth retrying (network, 5xx, 429). */
  retryable: boolean;
  /** Import summary of the target, stored on the job (R-DH-3). */
  summary: unknown;
  counts?: { imported: number; updated: number; ignored: number; deleted: number };
  conflicts?: number;
  error?: string;
  artifact?: { name: string; type: string; data: Buffer };
}

export interface ExportConnector<C = unknown> {
  kind: string;
  /** Validates the non secret configuration of a target. */
  configSchema: ZodType<C>;
  /** Period type the target expects (overrides the period's own type). */
  periodType(config: C): PeriodType | undefined;
  /** Secret-free payload, stored for inspection (dry-run) and audit reference. */
  buildPayload(points: ExportPoint[], config: C): unknown;
  send(payload: unknown, ctx: SendContext<C>): Promise<SendResult>;
  testConnection?(ctx: Omit<SendContext<C>, "dryRun">): Promise<{ ok: boolean; detail: string }>;
}
