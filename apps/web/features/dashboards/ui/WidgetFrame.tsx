"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { can } from "@mdp/shared";
import { useSession } from "@/features/shell/auth/SessionProvider";
import { Button } from "@/features/shell/ui/Button";
import { EmptyState, ErrorState, SKELETON_DELAY_MS, SLOW_HINT_MS } from "@/features/shell/ui/States";
import { useElapsed } from "@/features/shell/lib/network";
import { StateTag } from "@/features/shell/ui/StateTag";
import { exportUrl } from "../api/endpoints";
import { provisionalPercent } from "../lib/format";
import { useDashboardContext } from "../lib/context";
import type { QuerySpec } from "../types";
import { DrillDialog } from "./DrillDialog";

export type FrameStatus = "loading" | "ready" | "empty" | "error";

export interface WidgetFrameProps {
  id: string;
  title: string;
  status: FrameStatus;
  asOf?: string | null;
  provisionalShare?: number | null;
  /** Query behind the widget; enables drill-down and exports (R-DB-5). Absent for free text. */
  spec?: QuerySpec | null;
  /** Names of the filters this widget overrides locally (R-DB-4). */
  localFilters?: string[];
  errorMessage?: string;
  emptyMessage?: string;
  onRetry?: () => void;
  /** Failure behind the error state; a time limit or a lost connection is explained under the message. */
  error?: unknown;
  /** Toggle between chart and data table (accessible alternative). */
  tableToggle?: { showTable: boolean; onToggle: () => void };
  /** Extra controls (builder: edit, move, remove). */
  actions?: ReactNode;
  headingLevel?: 2 | 3;
  /**
   * Plain card of the reference screens (02, 03): only the title is drawn; the actions appear on hover and focus, the
   * timestamp and the provisional share stay in the page for assistive technologies (written, not removed).
   */
  bare?: boolean;
  children?: ReactNode;
}

/**
 * Common envelope of every widget (00 section 5.7): title, data state, actions menu, and the footer with the
 * timestamp of the data and the share of provisional records (R-DB-6).
 */
export function WidgetFrame({
  id,
  title,
  status,
  asOf,
  provisionalShare,
  spec,
  localFilters,
  errorMessage,
  emptyMessage,
  onRetry,
  error,
  tableToggle,
  actions,
  headingLevel = 3,
  bare = false,
  children,
}: WidgetFrameProps) {
  const t = useTranslations("dsb.frame");
  const tc = useTranslations("common");
  const format = useFormatter();
  const titleId = useId();
  const Heading = `h${headingLevel}` as "h2" | "h3";
  const hasData = status === "ready" || status === "empty";
  const percent = provisionalPercent(provisionalShare);

  return (
    <section className={bare ? "dsb-frame dsb-frame--bare" : "dsb-frame"} aria-labelledby={titleId} data-widget-id={id} id={`widget-${id}`}>
      <header className="dsb-frame-head">
        <Heading id={titleId} className="dsb-frame-title">
          {title}
        </Heading>
        <div className="dsb-frame-tools">
          {hasData && provisionalShare !== null && provisionalShare !== undefined ? (
            percent > 0 ? (
              <StateTag state="provisional" />
            ) : (
              <StateTag state="validated" />
            )
          ) : null}
          {tableToggle ? (
            <Button size="sm" aria-pressed={tableToggle.showTable} onClick={tableToggle.onToggle}>
              {tableToggle.showTable ? t("showChart") : t("showTable")}
            </Button>
          ) : null}
          {spec ? <WidgetMenu widgetId={id} title={title} spec={spec} disabled={!hasData} /> : null}
          {actions}
        </div>
      </header>

      {localFilters && localFilters.length > 0 ? (
        <p className="dsb-localfilter tiny">
          <span aria-hidden="true">⚲ </span>
          {t("localFilters", { filters: localFilters.join(", ") })}
        </p>
      ) : null}

      <div className="dsb-frame-body" aria-busy={status === "loading"}>
        {status === "loading" ? (
          <FrameLoading />
        ) : status === "error" ? (
          <ErrorState message={errorMessage} onRetry={onRetry} error={error} />
        ) : status === "empty" ? (
          <EmptyState>{emptyMessage}</EmptyState>
        ) : (
          children
        )}
      </div>

      {hasData && asOf ? (
        <footer className={bare ? "dsb-frame-foot tiny sr-only" : "dsb-frame-foot tiny"}>
          <span>{tc("lastUpdate", { date: format.dateTime(new Date(asOf), { dateStyle: "short", timeStyle: "short" }) })}</span>
          {provisionalShare !== null && provisionalShare !== undefined ? (
            <span>
              {" · "}
              {tc("provisionalShare", { percent: format.number(percent / 100, { style: "percent" }) })}
            </span>
          ) : null}
        </footer>
      ) : null}
    </section>
  );
}

/** Widget skeleton, drawn after a short delay (no flicker), with a "still loading" hint on slow connections. */
function FrameLoading() {
  const tc = useTranslations("common");
  const tn = useTranslations("shell.net");
  const visible = useElapsed(SKELETON_DELAY_MS);
  const slow = useElapsed(SLOW_HINT_MS);
  return (
    <div role="status" aria-live="polite">
      <span className="sr-only">{tc("loading")}</span>
      {visible ? <div className="ui-skeleton" style={{ height: 120 }} /> : null}
      {slow ? <p className="small">{tn("slow")}</p> : null}
    </div>
  );
}

/** Disclosure menu: drill-to-data, CSV and XLSX exports, copy link. Closes on Escape and outside click. */
export function WidgetMenu({ widgetId, title, spec, disabled }: { widgetId: string; title: string; spec: QuerySpec; disabled: boolean }) {
  const t = useTranslations("dsb.frame");
  const tc = useTranslations("common");
  const { projectId } = useDashboardContext();
  const { user } = useSession();
  // Interface hint only; the export route checks export:run on the server.
  const canExport = can(user, "export:run", { id: projectId, countryId: user.countryId });
  const [open, setOpen] = useState(false);
  const [drill, setDrill] = useState(false);
  const [copied, setCopied] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        ref.current?.querySelector<HTMLElement>("button[aria-expanded]")?.focus();
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  async function copyLink() {
    const url = new URL(window.location.href);
    url.hash = `widget-${widgetId}`;
    try {
      await navigator.clipboard.writeText(url.toString());
      setCopied(true);
      window.setTimeout(() => setCopied(false), 3000);
    } catch {
      // Clipboard may be unavailable (insecure context); the address bar already holds the link.
    }
    setOpen(false);
  }

  return (
    <div className="dsb-menu" ref={ref}>
      <button
        type="button"
        className="ui-btn dsb-menu-btn"
        data-size="sm"
        aria-expanded={open}
        aria-haspopup="true"
        aria-controls={menuId}
        aria-label={t("menu", { title })}
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
      >
        <span aria-hidden="true">…</span>
      </button>
      {open ? (
        <ul id={menuId} className="dsb-menu-list">
          <li>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                setDrill(true);
              }}
            >
              {tc("drillToData")}
            </button>
          </li>
          {canExport ? (
            <>
              <li>
                <a href={exportUrl(spec, "csv")} download onClick={() => setOpen(false)}>
                  {tc("exportCsv")}
                </a>
              </li>
              <li>
                <a href={exportUrl(spec, "xlsx")} download onClick={() => setOpen(false)}>
                  {tc("exportXlsx")}
                </a>
              </li>
            </>
          ) : null}
          <li>
            <button type="button" onClick={copyLink}>
              {t("copyLink")}
            </button>
          </li>
        </ul>
      ) : null}
      <span className="sr-only" role="status">
        {copied ? t("linkCopied") : ""}
      </span>
      {drill ? <DrillDialog title={title} spec={spec} onClose={() => setDrill(false)} /> : null}
    </div>
  );
}
