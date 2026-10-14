"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { useQueryClient } from "@tanstack/react-query";
import { useOnline } from "../lib/network";
import { WarningGlyph } from "../ui/Glyph";

/**
 * Connection banner: while the browser is offline, says that the figures on screen may be old (queries are paused,
 * nothing is erased). On reconnection the banner goes away, failed queries on screen are fetched again and a
 * polite message is announced. The live region is always present so that both changes are announced.
 */
export function OfflineBanner() {
  const t = useTranslations("shell.net");
  const online = useOnline();
  const queryClient = useQueryClient();
  const wasOffline = useRef(false);
  const [reconnected, setReconnected] = useState(false);

  useEffect(() => {
    if (!online) {
      wasOffline.current = true;
      setReconnected(false);
      return;
    }
    if (!wasOffline.current) return;
    wasOffline.current = false;
    setReconnected(true);
    // Stale queries refetch by themselves (refetchOnReconnect); those that failed during the outage are retried here.
    void queryClient.refetchQueries({ type: "active", predicate: (q) => q.state.status === "error" });
    const handle = setTimeout(() => setReconnected(false), 5000);
    return () => clearTimeout(handle);
  }, [online, queryClient]);

  return (
    <div role="status" aria-live="polite">
      {!online ? (
        <div className="ui-banner" data-tone="warning" data-testid="offline-banner">
          <WarningGlyph size={16} />
          <p>
            <strong>{t("offlineTitle")}</strong> {t("offlineText")}
          </p>
        </div>
      ) : reconnected ? (
        <span className="sr-only">{t("reconnected")}</span>
      ) : null}
    </div>
  );
}
