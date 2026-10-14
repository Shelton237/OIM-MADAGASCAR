"use client";

import { Fragment, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useCan } from "@/features/shell/auth/SessionProvider";
import { Button } from "@/features/shell/ui/Button";
import { CopyGlyph, LockGlyph } from "@/features/shell/ui/Glyph";
import { SelectField, TextField } from "@/features/shell/ui/Fields";
import { EmptyState, ErrorState, LoadingState } from "@/features/shell/ui/States";
import { Banner } from "@/features/shell/ui/Tags";
import { useToast } from "@/features/shell/ui/Toast";
import { auditCsvUrl, fetchAudit, type AuditEventRecord, type AuditFilters } from "../api";
import { adminErrorMessage } from "../errors";
import { ACTIONS_BY_CATEGORY, CATEGORY_ORDER, ENTITY_TYPES, actionKey, diffValues, entityName, isLong, shortId, shortValue } from "./format";

const PAGE_SIZE = 50;
const INLINE_CHANGES = 2;

function toIso(local: string): string | undefined {
  if (!local) return undefined;
  const date = new Date(local);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

function useCopy() {
  const t = useTranslations("adm.audit");
  const { notify } = useToast();
  return async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      notify(t("copied"));
    } catch {
      notify(t("copyFailed"), "error");
    }
  };
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const copy = useCopy();
  return (
    <button type="button" className="adm-copy" aria-label={label} title={label} onClick={() => copy(text)}>
      <CopyGlyph size={12} />
    </button>
  );
}

/** Action label with the technical code as tooltip; an unknown code falls back to the raw code. */
export function ActionLabel({ action }: { action: string }) {
  const t = useTranslations("adm.audit.actionLabel");
  const key = actionKey(action);
  return <span title={action}>{t.has(key) ? t(key) : action}</span>;
}

function ChangeLines({ event }: { event: AuditEventRecord }) {
  const t = useTranslations("adm.audit");
  const ta = useTranslations("adm.audit.summary");
  const changes = diffValues(event.previousValue, event.newValue);
  const summaryKey = actionKey(event.action);
  if (changes.length === 0) {
    return <span className="adm-aud-muted">{ta.has(summaryKey) ? ta(summaryKey) : "-"}</span>;
  }
  const shown = changes.slice(0, INLINE_CHANGES);
  return (
    <ul className="adm-diff">
      {shown.map((c) => (
        <li key={c.key || "value"}>
          {c.key ? <span className="adm-diff-key">{c.key}</span> : null}
          {c.from !== null ? <span className="adm-diff-old">{shortValue(c.from)}</span> : null}
          {c.from !== null && c.to !== null ? <span aria-hidden="true">→</span> : null}
          {c.to !== null ? <span className="adm-diff-new">{shortValue(c.to)}</span> : c.from !== null ? <span className="adm-aud-muted">{t("removed")}</span> : null}
        </li>
      ))}
      {changes.length > INLINE_CHANGES ? <li className="adm-aud-muted">{t("moreChanges", { count: changes.length - INLINE_CHANGES })}</li> : null}
    </ul>
  );
}

function hasDetail(event: AuditEventRecord): boolean {
  const changes = diffValues(event.previousValue, event.newValue);
  return changes.length > INLINE_CHANGES || changes.some((c) => isLong(c.from) || isLong(c.to));
}

function Detail({ event }: { event: AuditEventRecord }) {
  const t = useTranslations("adm.audit");
  const pretty = (v: unknown) => (v === null || v === undefined ? "" : JSON.stringify(v, null, 2));
  return (
    <div className="adm-detail">
      {[
        { label: t("col.previous"), value: event.previousValue },
        { label: t("col.next"), value: event.newValue },
      ].map((side) => (
        <div key={side.label}>
          <div className="adm-detail-head">
            <strong>{side.label}</strong>
            {side.value != null ? <CopyButton text={pretty(side.value)} label={t("copy")} /> : null}
          </div>
          <pre className="adm-json">{pretty(side.value) || "-"}</pre>
        </div>
      ))}
    </div>
  );
}

function EntityCell({ event }: { event: AuditEventRecord }) {
  const t = useTranslations("adm.audit");
  const te = useTranslations("adm.audit.entity");
  const name = entityName(event.previousValue, event.newValue);
  const type = te.has(event.entityType) ? te(event.entityType) : event.entityType;
  const id = shortId(event.entityId);
  return (
    <>
      <div>
        {name ? <strong>{name}</strong> : null}
        <span className={name ? "adm-aud-muted" : undefined}>{name ? ` · ${type}` : type}</span>
      </div>
      {id && event.entityId ? (
        <div className="adm-id">
          <code title={event.entityId}>{id}</code>
          <CopyButton text={event.entityId} label={t("copyId")} />
        </div>
      ) : null}
    </>
  );
}

/** Read-only, append-only audit log (R-AC-3, R-NF-16). There is deliberately no edit or delete control. */
export function AuditPage() {
  const t = useTranslations("adm.audit");
  const tc = useTranslations("adm.audit.category");
  const te = useTranslations("adm.errors");
  const tl = useTranslations("adm.audit.actionLabel");
  const tn = useTranslations("adm.audit.entity");
  const format = useFormatter();
  const allowed = useCan("audit:read_all");

  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [action, setAction] = useState("");
  const [entityType, setEntityType] = useState("");
  const [offset, setOffset] = useState(0);
  const [open, setOpen] = useState<string | null>(null);

  const filters: AuditFilters = {
    from: toIso(from),
    to: toIso(to),
    action: action || undefined,
    entityType: entityType || undefined,
  };
  const dirty = Boolean(from || to || action || entityType);

  const audit = useQuery({
    queryKey: ["audit", filters, offset],
    queryFn: ({ signal }) => fetchAudit(filters, PAGE_SIZE, offset, signal),
    placeholderData: keepPreviousData,
    enabled: allowed,
  });

  if (!allowed) return <ErrorState message={te("forbidden")} />;
  const items = audit.data?.items ?? [];
  const total = audit.data?.total;

  function reset() {
    setFrom("");
    setTo("");
    setAction("");
    setEntityType("");
    setOffset(0);
  }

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
      <Banner icon={<LockGlyph size={16} />}>{t("readOnly")}</Banner>

      <form className="adm-toolbar adm-audit-filters" role="search" aria-label={t("filters.label")} onSubmit={(e) => e.preventDefault()}>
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
          {CATEGORY_ORDER.map((c) => (
            <optgroup key={c} label={tc(c)}>
              {ACTIONS_BY_CATEGORY[c].map((a) => (
                <option key={a} value={a}>
                  {tl.has(actionKey(a)) ? tl(actionKey(a)) : a}
                </option>
              ))}
            </optgroup>
          ))}
        </SelectField>
        <SelectField
          label={t("filters.entityType")}
          value={entityType}
          onChange={(e) => {
            setEntityType(e.target.value);
            setOffset(0);
          }}
        >
          <option value="">{t("filters.allTypes")}</option>
          {ENTITY_TYPES.map((x) => (
            <option key={x} value={x}>
              {tn.has(x) ? tn(x) : x}
            </option>
          ))}
        </SelectField>
        <Button type="button" onClick={reset} disabled={!dirty}>
          {t("filters.reset")}
        </Button>
      </form>

      {audit.isPending ? (
        <LoadingState />
      ) : audit.isError ? (
        <ErrorState message={adminErrorMessage(te, audit.error)} error={audit.error} onRetry={() => audit.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState action={dirty ? <Button onClick={reset}>{t("filters.reset")}</Button> : null}>{t("empty")}</EmptyState>
      ) : (
        <>
          <div className="ui-tablewrap adm-audit-wrap" aria-busy={audit.isFetching}>
            <table className="ui-table adm-audit-table">
              <caption className="sr-only">{t("caption")}</caption>
              <thead>
                <tr>
                  <th scope="col" className="adm-col-when">
                    {t("col.when")}
                  </th>
                  <th scope="col">{t("col.actor")}</th>
                  <th scope="col">{t("col.action")}</th>
                  <th scope="col">{t("col.entity")}</th>
                  <th scope="col">{t("col.changes")}</th>
                  <th scope="col" className="hide-narrow">
                    {t("col.ip")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((e) => {
                  const expandable = hasDetail(e);
                  const expanded = open === e.id;
                  return (
                    <Fragment key={e.id}>
                      <tr>
                        <td className="adm-col-when">
                          {format.dateTime(new Date(e.occurredAt), { dateStyle: "short", timeStyle: "medium" })}
                        </td>
                        <td>{e.actorEmail ?? <span className="adm-aud-muted">{t("system")}</span>}</td>
                        <td>
                          <ActionLabel action={e.action} />
                        </td>
                        <td>
                          <EntityCell event={e} />
                        </td>
                        <td>
                          <ChangeLines event={e} />
                          {expandable ? (
                            <button type="button" className="adm-more" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : e.id)}>
                              {expanded ? t("hideDetail") : t("showDetail")}
                            </button>
                          ) : null}
                        </td>
                        <td className="hide-narrow">{e.ip ? <code className="adm-ip">{e.ip}</code> : ""}</td>
                      </tr>
                      {expanded ? (
                        <tr className="adm-detail-row">
                          <td colSpan={6}>
                            <Detail event={e} />
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
          <nav className="adm-pager" aria-label={t("pagination.label")}>
            <span className="small" aria-live="polite">
              {typeof total === "number"
                ? t("pagination.rangeOf", { from: offset + 1, to: offset + items.length, total })
                : t("pagination.range", { from: offset + 1, to: offset + items.length })}
              {typeof total !== "number" && items.length === PAGE_SIZE ? ` · ${t("pagination.fullPage")}` : ""}
            </span>
            <Button size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>
              {t("pagination.previous")}
            </Button>
            <Button
              size="sm"
              disabled={typeof total === "number" ? offset + items.length >= total : items.length < PAGE_SIZE}
              onClick={() => setOffset(offset + PAGE_SIZE)}
            >
              {t("pagination.next")}
            </Button>
          </nav>
          <p className="tiny">{t("exportNote")}</p>
        </>
      )}
    </section>
  );
}
