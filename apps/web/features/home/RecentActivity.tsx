"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useQuery } from "@tanstack/react-query";
import { fetchAudit } from "@/features/admin/api";
import { ActionLabel } from "@/features/admin/audit/AuditPage";
import { useDateTime } from "@/features/admin/common";
import { useCan } from "@/features/shell/auth/SessionProvider";
import { ErrorState, LoadingState } from "@/features/shell/ui/States";
import "./home.css";

/**
 * Last entries of the audit log. Shown only to users who may read the whole log (`audit:read_all`): the block reads
 * the same API as the audit screen and grants nothing more.
 */
export function RecentActivity({ headingId }: { headingId: string }) {
  const t = useTranslations("home.activity");
  const dateTime = useDateTime();
  const allowed = useCan("audit:read_all");
  const activity = useQuery({ queryKey: ["home", "activity"], queryFn: ({ signal }) => fetchAudit({}, 5, 0, signal), enabled: allowed, retry: false });
  if (!allowed) return null;
  return (
    <section className="ui-card home-block" aria-labelledby={headingId}>
      <div className="home-block-head">
        <h2 id={headingId}>{t("title")}</h2>
        <Link href="/admin/audit">{t("all")}</Link>
      </div>
      {activity.isPending ? (
        <LoadingState rows={3} />
      ) : activity.isError ? (
        <ErrorState error={activity.error} onRetry={() => activity.refetch()} />
      ) : activity.data.items.length === 0 ? (
        <p className="small">{t("none")}</p>
      ) : (
        <ul className="home-activity">
          {activity.data.items.map((e) => (
            <li key={e.id}>
              <span className="home-row-text">
                <ActionLabel action={e.action} />
                {e.actorEmail ? <span className="small"> · {e.actorEmail}</span> : null}
              </span>
              <span className="small">{dateTime(e.occurredAt)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
