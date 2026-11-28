"use client";

import { useEffect, useRef } from "react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useQuery } from "@tanstack/react-query";
import { useDataState } from "../context/DataStateContext";
import { fetchDisclaimer } from "../lib/context-api";
import { WarningGlyph } from "../ui/Glyph";

export interface DataStateBannerProps {
  /**
   * Share of non-validated records in the view, between 0 and 1. `0` means the view is entirely validated or
   * published: no banner is drawn (the page shows a Validated tag instead). Omit when unknown: the banner stays.
   */
  share?: number | null;
  /**
   * The share is the highest among several blocks of the view, not the share of the view as a whole: the banner then
   * says "up to", so that it is not read as "everything here is provisional".
   */
  upTo?: boolean;
}

/**
 * Provisional data banner (R-VW-1, 00-design-system.md 5.6 and 7). Not dismissible. Its text is the
 * administrator's configurable disclaimer for the current language, falling back to the default wording.
 */
export function DataStateBanner({ share = null, upTo = false }: DataStateBannerProps) {
  const t = useTranslations("state");
  const locale = useLocale() as "fr" | "en";
  const format = useFormatter();
  const ref = useRef<HTMLDivElement>(null);
  const { setPresence } = useDataState();
  const hidden = share === 0;

  const disclaimer = useQuery({
    queryKey: ["settings", "disclaimer"],
    queryFn: ({ signal }) => fetchDisclaimer(signal),
    staleTime: 300_000,
    retry: false,
  });
  const custom = disclaimer.data?.text?.[locale]?.trim();
  // The configurable text may already start with the title word ("Provisoire. Les chiffres..."): do not repeat it.
  const title = t("provisional");
  const startsWithTitle = Boolean(custom && custom.toLowerCase().startsWith(`${title.toLowerCase()}.`));

  useEffect(() => {
    if (hidden) {
      setPresence(null);
      return;
    }
    setPresence({ share, offscreen: false });
    const node = ref.current;
    if (!node || typeof IntersectionObserver === "undefined") return () => setPresence(null);
    const observer = new IntersectionObserver(([entry]) => {
      if (entry) setPresence({ share, offscreen: !entry.isIntersecting });
    });
    observer.observe(node);
    return () => {
      observer.disconnect();
      setPresence(null);
    };
  }, [hidden, share, setPresence]);

  if (hidden) return null;

  return (
    <div ref={ref} className="ui-banner ui-provisional" data-tone="warning" role="note" data-testid="data-state-banner">
      <WarningGlyph size={16} />
      <div>
        {custom ? (
          <p>
            {startsWithTitle ? (
              <>
                <strong>{custom.slice(0, title.length + 1)}</strong>
                {custom.slice(title.length + 1)}
              </>
            ) : (
              <>
                <strong>{title}.</strong> {custom}
              </>
            )}
          </p>
        ) : (
          <p>{t.rich("banner.provisional", { strong: (chunks) => <strong>{chunks}</strong> })}</p>
        )}
        {share !== null ? (
          <p className="small">{t(upTo ? "banner.shareUpTo" : "banner.share", { percent: format.number(share, { style: "percent", maximumFractionDigits: 1 }) })}</p>
        ) : null}
        <details className="small">
          <summary>{t("banner.more")}</summary>
          <p>{t("banner.exportRule")}</p>
        </details>
      </div>
    </div>
  );
}
