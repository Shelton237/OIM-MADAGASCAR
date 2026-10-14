"use client";

/** Content of the hover card of the map: a title and a few label / value rows (same figures as the side panel, never more). */
export interface MapCard {
  title: string;
  subtitle?: string;
  rows: { label: string; value: string; note?: string }[];
}

/** Hover card positioned next to the pointer (or the focused element). Presentational: the same text is in the table and panel. */
export function MapTooltip({ card, x, y, boxWidth }: { card: MapCard; x: number; y: number; boxWidth?: number }) {
  // Flip to the left of the pointer near the right edge, so the card never overflows the map (no horizontal scroll at 360 px).
  const flip = boxWidth !== undefined && x > boxWidth - 240;
  return (
    <div className="map-tooltip" style={{ left: flip ? undefined : x + 14, right: flip && boxWidth !== undefined ? boxWidth - x + 14 : undefined, top: y + 14 }} role="presentation">
      <p className="map-tooltip-title">{card.title}</p>
      {card.subtitle ? <p className="map-tooltip-sub">{card.subtitle}</p> : null}
      {card.rows.length > 0 ? (
        <dl className="map-tooltip-rows">
          {card.rows.map((r) => (
            <div key={r.label} className="map-tooltip-row">
              <dt>{r.label}</dt>
              <dd className="num">
                {r.value}
                {r.note ? <span className="map-tooltip-note">{r.note}</span> : null}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
    </div>
  );
}
