import { useEffect, useState, useSyncExternalStore } from "react";
import { onlineManager } from "@tanstack/react-query";
import { isApiError } from "./api";

/** Retries of a failed query: none for 4xx (authorisation, validation, not found), two for 5xx and connection errors. */
export const MAX_QUERY_RETRIES = 2;

export function shouldRetryQuery(failureCount: number, error: unknown): boolean {
  if (isApiError(error) && error.status < 500) return false;
  return failureCount < MAX_QUERY_RETRIES;
}

/** Exponential backoff on the failure count (1, 2, ...): 2 s, then 4 s, never more than 8 s between attempts. */
export function queryRetryDelay(attempt: number): number {
  return Math.min(1000 * 2 ** attempt, 8000);
}

let wired = false;

/**
 * Feeds TanStack Query's online state from navigator.onLine and the online/offline events: queries pause while
 * offline and refetch on reconnection (refetchOnReconnect). Idempotent; no-op outside the browser.
 */
export function wireOnlineManager(): void {
  if (wired || typeof window === "undefined") return;
  wired = true;
  onlineManager.setEventListener((setOnline) => {
    const update = () => setOnline(navigator.onLine !== false);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  });
}

/** True while the browser reports a connection (server render: assumed online). */
export function useOnline(): boolean {
  return useSyncExternalStore(
    (notify) => onlineManager.subscribe(notify),
    () => onlineManager.isOnline(),
    () => true,
  );
}

/**
 * True once `active` has stayed true for `ms` milliseconds; false again as soon as it turns false. Used to show a
 * skeleton only after a short delay (no flicker on fast answers) and a "still loading" hint on slow ones.
 */
export function useElapsed(ms: number, active = true): boolean {
  const [elapsed, setElapsed] = useState(ms <= 0 && active);
  useEffect(() => {
    if (!active) {
      setElapsed(false);
      return;
    }
    if (ms <= 0) {
      setElapsed(true);
      return;
    }
    setElapsed(false);
    const handle = setTimeout(() => setElapsed(true), ms);
    return () => clearTimeout(handle);
  }, [ms, active]);
  return elapsed;
}
