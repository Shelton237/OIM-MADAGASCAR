"use client";

import { useEffect, useRef, useState } from "react";
import { useLocale } from "next-intl";
import { useQueryClient } from "@tanstack/react-query";
import { effectiveTheme } from "@/features/shell/lib/preferences";
import type { MapTheme } from "./lib/palette";

/** Theme in effect (explicit data-theme or OS preference), updated when the user toggles it. */
export function useMapTheme(): MapTheme {
  const [theme, setTheme] = useState<MapTheme>("light");
  useEffect(() => {
    const update = () => setTheme(effectiveTheme());
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    const media = window.matchMedia?.("(prefers-color-scheme: dark)");
    media?.addEventListener?.("change", update);
    return () => {
      observer.disconnect();
      media?.removeEventListener?.("change", update);
    };
  }, []);
  return theme;
}

/** True when the user asked for reduced motion: no automatic playback (00 section 10, 01 section 5.1). */
export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!media) return;
    const update = () => setReduced(media.matches);
    update();
    media.addEventListener?.("change", update);
    return () => media.removeEventListener?.("change", update);
  }, []);
  return reduced;
}

export function useFullscreen(target: React.RefObject<HTMLElement | null>): { active: boolean; toggle: () => void } {
  const [active, setActive] = useState(false);
  useEffect(() => {
    const onChange = () => setActive(document.fullscreenElement !== null && document.fullscreenElement === target.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, [target]);
  const toggle = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void target.current?.requestFullscreen?.();
  };
  return { active, toggle };
}

/**
 * Layer, indicator and unit labels come localized from the analytics API (interface language cookie); the query keys
 * do not carry the language, so the map queries are refetched when the user switches language.
 */
export function useRefetchOnLocaleChange(): void {
  const locale = useLocale();
  const qc = useQueryClient();
  const previous = useRef(locale);
  useEffect(() => {
    if (previous.current === locale) return;
    previous.current = locale;
    void qc.invalidateQueries({ queryKey: ["map"] });
  }, [locale, qc]);
}
