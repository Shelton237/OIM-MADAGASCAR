"use client";

import { useTranslations } from "next-intl";
import { Button } from "@/features/shell/ui/Button";
import { WidgetRenderer } from "../widgets/WidgetRenderer";
import type { WidgetConfig } from "../types";

export interface GridEditing {
  onEdit: (id: string) => void;
  onMove: (id: string, delta: -1 | 1) => void;
  onResize: (id: string, delta: -1 | 1) => void;
  onRemove: (id: string) => void;
}

function Controls({ widget, index, count, editing, name }: { widget: WidgetConfig; index: number; count: number; editing: GridEditing; name: string }) {
  const t = useTranslations("dsb.builder");
  return (
    <div className="dsb-controls" role="group" aria-label={t("controls", { title: name })}>
      <Button size="sm" onClick={() => editing.onEdit(widget.id)} aria-label={t("edit", { title: name })}>
        {t("editShort")}
      </Button>
      <Button size="sm" disabled={index === 0} onClick={() => editing.onMove(widget.id, -1)} aria-label={t("moveEarlier", { title: name })}>
        <span aria-hidden="true">←</span>
      </Button>
      <Button size="sm" disabled={index === count - 1} onClick={() => editing.onMove(widget.id, 1)} aria-label={t("moveLater", { title: name })}>
        <span aria-hidden="true">→</span>
      </Button>
      <Button size="sm" disabled={widget.layout.w <= 3} onClick={() => editing.onResize(widget.id, -1)} aria-label={t("narrower", { title: name })}>
        <span aria-hidden="true">−</span>
      </Button>
      <Button size="sm" disabled={widget.layout.w >= 12} onClick={() => editing.onResize(widget.id, 1)} aria-label={t("wider", { title: name })}>
        <span aria-hidden="true">+</span>
      </Button>
      <Button size="sm" variant="danger" onClick={() => editing.onRemove(widget.id)} aria-label={t("remove", { title: name })}>
        <span aria-hidden="true">✕</span>
      </Button>
    </div>
  );
}

/** 12-column flow grid. Order and width are edited with buttons (keyboard friendly), no drag and drop needed. */
export function DashboardGrid({ widgets, editing }: { widgets: WidgetConfig[]; editing?: GridEditing }) {
  const typeNames = useTranslations("dsb.widget.type");
  return (
    <div className="dsb-grid">
      {widgets.map((w, i) => (
        <div key={w.id} className={`dsb-cell dsb-w-${w.layout.w} dsb-h-${w.layout.h}`}>
          <WidgetRenderer
            widget={w}
            headingLevel={2}
            actions={
              editing ? (
                <Controls widget={w} index={i} count={widgets.length} editing={editing} name={w.title.trim() || typeNames(w.type)} />
              ) : undefined
            }
          />
        </div>
      ))}
    </div>
  );
}
