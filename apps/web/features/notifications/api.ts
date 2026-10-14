import type {
  ChannelInput,
  ChannelPatch,
  ChannelView,
  ContactChannel,
  ContactView,
  DeliveryLogEntry,
  DigestMode,
  GatewayChannel,
  GatewayPreferenceView,
  NotificationSettings,
  OutboxStatus,
  PreferenceEvent,
  UserChannel,
} from "@mdp/shared";
import { apiFetch } from "@/features/shell/lib/api";

/** Client of the notification gateway API (docs/api/workflow.md "Notifications", ADR-0021). */

export function fetchPreferences(signal?: AbortSignal) {
  return apiFetch<{ items: GatewayPreferenceView[] }>("/notification-preferences", { signal });
}

export function savePreferences(preferences: { event: PreferenceEvent; channel: UserChannel; enabled: boolean; digest?: DigestMode }[]) {
  return apiFetch<{ items: GatewayPreferenceView[] }>("/notification-preferences", { method: "PUT", body: { preferences } });
}

export function fetchContacts(signal?: AbortSignal) {
  return apiFetch<{ items: ContactView[] }>("/me/contacts", { signal });
}

export function addContact(channel: ContactChannel, phone: string) {
  return apiFetch<ContactView>("/me/contacts", { method: "POST", body: { channel, phone, consent: true } });
}

export function verifyContact(channel: ContactChannel, code: string) {
  return apiFetch<ContactView>(`/me/contacts/${channel}/verify`, { method: "POST", body: { code } });
}

export function resendCode(channel: ContactChannel) {
  return apiFetch<ContactView>(`/me/contacts/${channel}/resend`, { method: "POST", body: {} });
}

export function revokeContact(channel: ContactChannel) {
  return apiFetch<ContactView>(`/me/contacts/${channel}/revoke`, { method: "POST", body: {} });
}

export function deleteContact(channel: ContactChannel) {
  return apiFetch<{ ok: boolean }>(`/me/contacts/${channel}`, { method: "DELETE" });
}

export function peekAck(token: string, signal?: AbortSignal) {
  return apiFetch<{ alertId: string; status: string } | { error: string }>("/notifications/ack", { query: { token }, signal });
}

export function confirmAck(token: string, note?: string) {
  return apiFetch<{ alertId: string; acknowledged: boolean }>("/notifications/ack", { method: "POST", body: { token, ...(note ? { note } : {}) } });
}

// ---- administration

export type SettingsView = NotificationSettings & { smtpConfigured: boolean };

export function fetchSettings(signal?: AbortSignal) {
  return apiFetch<SettingsView>("/notifications/settings", { signal });
}

export function saveSettings(body: NotificationSettings) {
  return apiFetch<NotificationSettings>("/notifications/settings", { method: "PUT", body });
}

export function fetchChannels(signal?: AbortSignal) {
  return apiFetch<{ items: ChannelView[] }>("/notifications/channels", { signal });
}

export function createChannel(body: ChannelInput) {
  return apiFetch<ChannelView>("/notifications/channels", { method: "POST", body });
}

export function updateChannel(id: string, body: ChannelPatch) {
  return apiFetch<ChannelView>(`/notifications/channels/${id}`, { method: "PATCH", body });
}

export function deleteChannel(id: string) {
  return apiFetch<{ ok: boolean }>(`/notifications/channels/${id}`, { method: "DELETE" });
}

export function testChannel(id: string) {
  return apiFetch<{ queued: number }>(`/notifications/channels/${id}/test`, { method: "POST", body: {} });
}

export function testEmail() {
  return apiFetch<{ queued: number }>("/notifications/test-email", { method: "POST", body: {} });
}

export interface DeliveryFilters {
  status?: OutboxStatus | "";
  channel?: GatewayChannel | "";
}

export function fetchDeliveries(filters: DeliveryFilters, limit: number, offset: number, signal?: AbortSignal) {
  return apiFetch<{ items: DeliveryLogEntry[]; total: number }>("/notifications/deliveries", { query: { ...filters, limit, offset }, signal });
}
