"use client";

import { useTranslations } from "next-intl";

/**
 * Placeholder of the map while the boundaries and the renderer load: it keeps the height of the map (no layout jump)
 * and announces the loading to assistive technologies.
 */
export function MapSkeleton() {
  const t = useTranslations("map");
  return (
    <div className="map-skeleton" role="status" aria-live="polite" aria-busy="true">
      <span className="sr-only">{t("loading")}</span>
      <div className="ui-skeleton map-skeleton-shape" aria-hidden="true" />
    </div>
  );
}
