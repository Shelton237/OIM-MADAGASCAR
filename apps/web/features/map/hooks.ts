"use client";

import { useEffect, useRef, useState } from "react";
import { useLocale } from "next-intl";
import { useQueryClient } from "@tanstack/react-query";
import { effectiveTheme } from "@/features/shell/lib/preferences";
import { FALLBACK_MAP_COLORS, readMapColors, type MapColors, type MapTheme } from "./lib/palette";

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

/** Computed `--map-*` tokens, read again whenever the theme in effect changes (explicit choice or OS preference). */
export function useMapColors(theme: MapTheme): MapColors {
  const [colors, setColors] = useState<MapColors>(FALLBACK_MAP_COLORS);
  useEffect(() => setColors(readMapColors()), [theme]);
  return colors;
}

/**
 * A number that moves smoothly to its new value (about 250 ms) instead of jumping; immediate under reduced motion, on the
 * first value and in environments without requestAnimationFrame.
 */
export function useAnimatedNumber(value: number | null, reducedMotion: boolean, durationMs = 250): number | null {
  const [shown, setShown] = useState<number | null>(value);
  const from = useRef<number | null>(value);
  useEffect(() => {
    const start = from.current;
    if (value === null || start === null || reducedMotion || start === value || typeof requestAnimationFrame !== "function") {
      from.current = value;
      setShown(value);
      return;
    }
    let frame = 0;
    const t0 = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - t0) / durationMs);
      const eased = 1 - (1 - t) ** 3;
      const v = start + (value - start) * eased;
      from.current = v;
      setShown(t >= 1 ? value : v);
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value, reducedMotion, durationMs]);
  return shown;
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
