import type { Role } from "@mdp/shared";
import { apiFetch, apiUrl } from "@/features/shell/lib/api";

export interface MembershipRecord {
  id: string;
  userId: string;
  projectId: string | null;
  role: Role;
  grantedBy: string | null;
  createdAt: string;
}

export interface UserRecord {
  id: string;
  countryId: string;
  email: string;
  name: string;
  locale: "fr" | "en";
  status: "active" | "disabled";
  authProvider: string;
  mustChangePassword: boolean;
  mfaEnabled: boolean;
  mfaGraceStartedAt: string | null;
  lastLoginAt: string | null;
  lockedUntil: string | null;
  failedLoginCount: number;
  createdAt: string;
  updatedAt: string;
  memberships: MembershipRecord[];
}

export interface ProjectRecord {
  id: string;
  countryId: string;
  code: string;
  name: string;
  description: string | null;
  status: string;
}

export interface AuditEventRecord {
  id: string;
  occurredAt: string;
  countryId: string | null;
  projectId: string | null;
  actorId: string | null;
  actorEmail: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  previousValue: unknown;
  newValue: unknown;
  ip: string | null;
  requestId: string | null;
}

export interface UserListParams {
  q?: string;
  status?: "active" | "disabled" | "";
  projectId?: string;
  limit: number;
  offset: number;
}

export interface UserListResult {
  items: UserRecord[];
  total: number;
}

export function fetchUsers(params: UserListParams, signal?: AbortSignal) {
  return apiFetch<UserListResult>("/users", { query: { ...params }, signal });
}

export function fetchProjects(signal?: AbortSignal) {
  return apiFetch<{ items: ProjectRecord[] }>("/projects", { signal });
}

/** Creates a project (project:create, administrators). The server validates the code and audits the creation. */
export function createProject(body: { code: string; name: string; description?: string }) {
  return apiFetch<ProjectRecord>("/projects", { method: "POST", body });
}

export interface CreateUserBody {
  email: string;
  name: string;
  locale: "fr" | "en";
  password?: string;
  mustChangePassword: boolean;
}

export function createUser(body: CreateUserBody) {
  return apiFetch<{ user: UserRecord; generatedPassword?: string }>("/users", { method: "POST", body });
}

export function updateUser(id: string, body: Partial<Pick<UserRecord, "name" | "email" | "locale" | "status">>) {
  return apiFetch<UserRecord>(`/users/${id}`, { method: "PATCH", body });
}

export function resetPassword(id: string) {
  return apiFetch<{ generatedPassword?: string }>(`/users/${id}/password-reset`, { method: "POST", body: {} });
}

/** Removes the user's second factor, recovery codes and trusted devices; revokes sessions; the user is notified. */
export function resetMfa(id: string) {
  return apiFetch<{ hadFactor: boolean }>(`/users/${id}/mfa-reset`, { method: "POST", body: {} });
}

export function grantMembership(userId: string, body: { role: Role; projectId?: string | null }) {
  return apiFetch<MembershipRecord>(`/users/${userId}/memberships`, { method: "POST", body });
}

export function revokeMembership(membershipId: string) {
  return apiFetch<{ ok: boolean }>(`/memberships/${membershipId}`, { method: "DELETE" });
}

export interface AuditFilters {
  from?: string;
  to?: string;
  action?: string;
  entityType?: string;
}

export function auditQuery(filters: AuditFilters, limit: number, offset: number) {
  return { ...filters, limit, offset };
}

export function fetchAudit(filters: AuditFilters, limit: number, offset: number, signal?: AbortSignal) {
  return apiFetch<{ items: AuditEventRecord[]; total?: number }>("/audit", { query: auditQuery(filters, limit, offset), signal });
}

/** Plain GET link so the browser downloads the CSV with its session cookie; the export is audited by the server. */
export function auditCsvUrl(filters: AuditFilters): string {
  return apiUrl("/audit", { ...filters, format: "csv", limit: 1000, offset: 0 });
}
