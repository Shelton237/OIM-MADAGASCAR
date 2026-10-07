"use client";

import { useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useCan } from "@/features/shell/auth/SessionProvider";
import { Button } from "@/features/shell/ui/Button";
import { SelectField, TextField } from "@/features/shell/ui/Fields";
import { EmptyState, ErrorState, LoadingState } from "@/features/shell/ui/States";
import { Banner } from "@/features/shell/ui/Tags";
import { auditCsvUrl, fetchAudit, type AuditFilters } from "../api";
import { adminErrorMessage } from "../errors";

const PAGE_SIZE = 50;

/** Actions recorded by the core module (docs/api/users.md). Filtering sends the exact value to the API. */
const ACTIONS = [
  "user.create",
  "user.update",
  "user.disable",
  "user.enable",
  "user.password_reset",
  "membership.grant",
  "membership.revoke",
  "project.create",
  "settings.auth_policy.update",
  "auth.login",
  "auth.login_failed",
  "auth.account_locked",
  "auth.logout",
  "auth.password_change",
  "audit.export",
] as const;

function toIso(local: string): string | undefined {
  if (!local) return undefined;
  const date = new Date(local);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

function Json({ value }: { value: unknown }) {
  if (value === null || value === undefined) return <span className="small">&mdash;</span>;
  return <pre className="adm-json">{JSON.stringify(value, null, 1)}</pre>;
}

/** Read-only, append-only audit log (R-AC-3, R-NF-16). There is deliberately no edit or delete control. */
export function AuditPage() {
  const t = useTranslations("adm.audit");
  const te = useTranslations("adm.errors");
  const format = useFormatter();
  const allowed = useCan("audit:read_all");

  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [action, setAction] = useState("");
  const [entityType, setEntityType] = useState("");
  const [offset, setOffset] = useState(0);

  const filters: AuditFilters = {
    from: toIso(from),
    to: toIso(to),
    action: action || undefined,
    entityType: entityType.trim() || undefined,
  };

  const audit = useQuery({
    queryKey: ["audit", filters, offset],
    queryFn: ({ signal }) => fetchAudit(filters, PAGE_SIZE, offset, signal),
    placeholderData: keepPreviousData,
    enabled: allowed,
  });

  if (!allowed) return <ErrorState message={te("forbidden")} />;
  const items = audit.data?.items ?? [];

  return (
    <section aria-labelledby="audit-title">
      <div className="adm-toolbar" style={{ justifyContent: "space-between" }}>
        <h1 id="audit-title" style={{ margin: 0 }}>
          {t("title")}
        </h1>
        <a className="ui-btn" href={auditCsvUrl(filters)} download>
          {t("export")}
        </a>
      </div>
      <Banner>{t("readOnly")}</Banner>

      <form
        className="adm-toolbar"
        role="search"
        aria-label={t("filters.label")}
        onSubmit={(e) => e.preventDefault()}
      >
        <TextField
          label={t("filters.from")}
          type="datetime-local"
          value={from}
          onChange={(e) => {
            setFrom(e.target.value);
            setOffset(0);
          }}
        />
        <TextField
          label={t("filters.to")}
          type="datetime-local"
          value={to}
          onChange={(e) => {
            setTo(e.target.value);
            setOffset(0);
          }}
        />
        <SelectField
          label={t("filters.action")}
          value={action}
          onChange={(e) => {
            setAction(e.target.value);
            setOffset(0);
          }}
        >
          <option value="">{t("filters.allActions")}</option>
          {ACTIONS.map((a) => (
            <option key={a} value={a}>
              {a}
            </option>
          ))}
        </SelectField>
        <TextField
          label={t("filters.entityType")}
          value={entityType}
          onChange={(e) => {
            setEntityType(e.target.value);
            setOffset(0);
          }}
          placeholder="user"
        />
      </form>

      {audit.isPending ? (
        <LoadingState />
      ) : audit.isError ? (
        <ErrorState message={adminErrorMessage(te, audit.error)} onRetry={() => audit.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState>{t("empty")}</EmptyState>
      ) : (
        <>
          <div className="ui-tablewrap" aria-busy={audit.isFetching}>
            <table className="ui-table">
              <caption className="sr-only">{t("caption")}</caption>
              <thead>
                <tr>
                  <th scope="col">{t("col.when")}</th>
                  <th scope="col">{t("col.actor")}</th>
                  <th scope="col">{t("col.action")}</th>
                  <th scope="col">{t("col.entity")}</th>
                  <th scope="col">{t("col.previous")}</th>
                  <th scope="col">{t("col.next")}</th>
                  <th scope="col" className="hide-narrow">
                    {t("col.ip")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((e) => (
                  <tr key={e.id}>
                    <td>{format.dateTime(new Date(e.occurredAt), { dateStyle: "medium", timeStyle: "medium" })}</td>
                    <td>{e.actorEmail ?? <span className="small">{t("system")}</span>}</td>
                    <td>
                      <code>{e.action}</code>
                    </td>
                    <td>
                      {e.entityType}
                      {e.entityId ? <div className="tiny">{e.entityId}</div> : null}
                    </td>
                    <td>
                      <Json value={e.previousValue} />
                    </td>
                    <td>
                      <Json value={e.newValue} />
                    </td>
                    <td className="hide-narrow">{e.ip ?? ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <nav className="adm-pager" aria-label={t("pagination.label")}>
            <span className="small" aria-live="polite">
              {t("pagination.range", { from: offset + 1, to: offset + items.length })}
            </span>
            <Button size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>
              {t("pagination.previous")}
            </Button>
            <Button size="sm" disabled={items.length < PAGE_SIZE} onClick={() => setOffset(offset + PAGE_SIZE)}>
              {t("pagination.next")}
            </Button>
          </nav>
          <p className="tiny">{t("exportNote")}</p>
        </>
      )}
    </section>
  );
}
