"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSession } from "../auth/SessionProvider";
import { canAny } from "../lib/access";
import { useProjectContext } from "../context/ProjectContext";
import { acknowledgeAlert, alertTitle, fetchOpenAlerts } from "../lib/context-api";
import { useToast } from "../ui/Toast";
import { BellIcon } from "./Icons";

const REFRESH_MS = 60_000;

/** Alert bell (00-design-system.md 5.2, R-AL-4, R-AL-5): open alerts, acknowledgement and a link to the history. */
export function AlertsBell() {
  const t = useTranslations("shell.alerts");
  const format = useFormatter();
  const { notify } = useToast();
  const { user } = useSession();
  const queryClient = useQueryClient();
  const { projectId } = useProjectContext();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  const alerts = useQuery({
    queryKey: ["alerts", "open", projectId],
    queryFn: ({ signal }) => fetchOpenAlerts(projectId as string, signal),
    enabled: Boolean(projectId),
    refetchInterval: REFRESH_MS,
    retry: false,
  });
  const ack = useMutation({
    mutationFn: acknowledgeAlert,
    onSuccess: async () => {
      notify(t("acknowledged"));
      await queryClient.invalidateQueries({ queryKey: ["alerts"] });
    },
    onError: () => notify(t("ackFailed"), "error"),
  });

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const items = alerts.data?.items ?? [];
  const count = alerts.data?.total ?? items.length;
  const canSeeHistory = canAny(user, "threshold:manage");
  const label = count > 0 ? t("ariaCount", { count }) : t("aria");

  return (
    <div className="shell-usermenu" ref={ref}>
      <button
        ref={trigger}
        type="button"
        className="shell-topbtn shell-bell"
        aria-expanded={open}
        aria-haspopup="true"
        aria-controls="alerts-menu"
        aria-label={label}
        onClick={() => setOpen((v) => !v)}
      >
        <BellIcon />
        {count > 0 ? (
          <span className="shell-bell-count" aria-hidden="true">
            {count > 99 ? "99+" : count}
          </span>
        ) : null}
      </button>
      <span className="sr-only" aria-live="polite">
        {count > 0 ? t("ariaCount", { count }) : ""}
      </span>
      {open ? (
        <div id="alerts-menu" className="shell-menu shell-alerts" role="group" aria-label={t("title")}>
          <h2>{t("title")}</h2>
          {alerts.isError ? (
            <p className="small" role="alert">
              {t("loadFailed")}
            </p>
          ) : items.length === 0 ? (
            <p className="small">{alerts.isPending ? t("loading") : t("none")}</p>
          ) : (
            <ul className="shell-alert-list">
              {items.map((a) => (
                <li key={a.id}>
                  <strong>{alertTitle(a)}</strong>
                  <span className="tiny">{format.dateTime(new Date(a.raisedAt), { dateStyle: "medium", timeStyle: "short" })}</span>
                  <button
                    type="button"
                    className="ui-btn"
                    data-size="sm"
                    disabled={ack.isPending}
                    onClick={() => ack.mutate(a.id)}
                    aria-label={t("acknowledgeLabel", { title: alertTitle(a) })}
                  >
                    {t("acknowledge")}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {canSeeHistory ? (
            <p>
              <Link href="/admin/thresholds?tab=alerts" onClick={() => setOpen(false)}>
                {t("history")}
              </Link>
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
