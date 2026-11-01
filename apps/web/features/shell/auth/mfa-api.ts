import type { SecondFactorMethod } from "@mdp/shared";
import { apiFetch } from "../lib/api";

/** Client of the second-factor routes (docs/api/users.md, "Second factor"). */

export interface TrustedDeviceRecord {
  id: string;
  createdAt: string;
  lastUsedAt: string;
  expiresAt: string;
  userAgent: string | null;
  current: boolean;
}

/** MfaObligation of @mdp/shared as serialised by the API (dates as ISO strings). */
export type ObligationRecord = { status: "none" } | { status: "grace" | "blocked"; graceEndsAt: string };

export interface MfaStatusRecord {
  enabled: boolean;
  method: SecondFactorMethod | null;
  confirmedAt: string | null;
  pendingEnrolment: boolean;
  recoveryCodesRemaining: number;
  trustedDevices: TrustedDeviceRecord[];
  required: boolean;
  obligation: ObligationRecord;
  issuer: string;
}

export interface EnrolmentStartRecord {
  secret: string;
  otpauthUrl: string;
  issuer: string;
  account: string;
}

export const MFA_STATUS_KEY = ["me", "mfa"] as const;

export function fetchMfaStatus(signal?: AbortSignal) {
  return apiFetch<MfaStatusRecord>("/auth/mfa", { signal });
}

export function startEnrolment() {
  return apiFetch<EnrolmentStartRecord>("/auth/mfa/enrol", { method: "POST", body: {} });
}

export function confirmEnrolment(code: string) {
  return apiFetch<{ recoveryCodes: string[] }>("/auth/mfa/enrol/confirm", { method: "POST", body: { code } });
}

export function disableMfa(password: string, code: string) {
  return apiFetch<{ ok: boolean }>("/auth/mfa/disable", { method: "POST", body: { password, code } });
}

export function regenerateRecoveryCodes(code: string) {
  return apiFetch<{ recoveryCodes: string[] }>("/auth/mfa/recovery-codes", { method: "POST", body: { code } });
}

export function revokeDevice(id: string) {
  return apiFetch<{ revoked: number }>(`/auth/mfa/devices/${id}`, { method: "DELETE" });
}

export function revokeAllDevices() {
  return apiFetch<{ revoked: number }>("/auth/mfa/devices", { method: "DELETE" });
}
