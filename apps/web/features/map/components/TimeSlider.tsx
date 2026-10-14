"use client";

import { useId, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { TimeStep } from "../api/types";
import { indexAfterKey, periodLabel, periodTick, SPEEDS, type Period, type Speed } from "../lib/timeline";
import { PauseGlyph, PlayGlyph } from "@/features/shell/ui/Glyph";

export interface SliderHistogram {
  /** Entries per period (bars above the axis); null while unknown. */
  entries: number[] | null;
  /** Exits per period (bars below the axis); null while unknown. */
  exits: number[] | null;
  /** Periods with at least one active alert (markers). */
  alerts: ReadonlySet<number>;
}

export interface TimeSliderProps {
  periods: readonly Period[];
  index: number;
  onIndex: (index: number) => void;
  step: TimeStep;
  steps: readonly TimeStep[];
  onStep: (step: TimeStep) => void;
  playing: boolean;
  onTogglePlay: () => void;
  speed: Speed;
  onSpeed: (speed: Speed) => void;
  reducedMotion: boolean;
  disabled?: boolean;
  /** Text on the right of the play bar (for example "02/06/2026 : 269 entrées · 141 sorties"). */
  summary?: ReactNode;
  /** Daily entries and exits drawn in the track, with alert markers. */
  histogram?: SliderHistogram | null;
}

const STEP_KEY = { day: "stepDay", week: "stepWeek", month: "stepMonth" } as const;
const HW = 1000;
const HH = 44;

function Histogram({ periods, index, histogram }: { periods: readonly Period[]; index: number; histogram: SliderHistogram }) {
  const n = periods.length;
  if (n === 0) return null;
  const entries = histogram.entries ?? [];
  const exits = histogram.exits ?? [];
  const max = Math.max(1, ...entries, ...exits);
  const mid = HH * 0.62;
  const up = mid - 2;
  const down = HH - mid - 4;
  // Bars are centred on the slider positions (the thumb travels from the first to the last period).
  const x = (i: number) => (n === 1 ? HW / 2 : (i / (n - 1)) * HW);
  const bw = Math.max(1, Math.min(14, (HW / Math.max(1, n)) * 0.7));
  return (
    <svg className="map-histo" viewBox={`0 0 ${HW} ${HH}`} preserveAspectRatio="none" aria-hidden="true">
      {periods.map((p, i) => {
        const e = entries[i] ?? 0;
        const o = exits[i] ?? 0;
        const he = (Math.sqrt(e / max) * up) | 0;
        const ho = (Math.sqrt(o / max) * down) | 0;
        const past = i <= index;
        return (
          <g key={p.start} className={past ? "map-histo-past" : undefined}>
            {e > 0 ? <rect x={x(i) - bw / 2} y={mid - Math.max(1, he)} width={bw} height={Math.max(1, he)} className="map-histo-in" /> : null}
            {o > 0 ? <rect x={x(i) - bw / 2} y={mid + 1} width={bw} height={Math.max(1, ho)} className="map-histo-out" /> : null}
            {histogram.alerts.has(i) ? <path d={`M${x(i)} 0 l5 7 h-10 z`} className="map-histo-alert" /> : null}
          </g>
        );
      })}
      <line x1="0" x2={HW} y1={mid} y2={mid} className="map-histo-axis" />
    </svg>
  );
}

/**
 * Time slider (R-MP-6). Keys: arrows +-1 period, Page keys +-7, Home and End. Step and speed are visible segmented buttons;
 * the track shows the daily entries (above) and exits (below) with alert markers. Playback is off under reduced motion.
 */
export function TimeSlider(props: TimeSliderProps) {
  const t = useTranslations("map.timeline");
  const locale = useLocale();
  const id = useId();
  const { periods, index } = props;
  const current = periods[index];
  const disabled = props.disabled || periods.length === 0;
  const longLabel = current ? periodLabel(current, props.step, locale, true) : "";
  const shortLabel = current ? periodTick(current, props.step, locale) : "";

  const stride = Math.max(1, Math.ceil(periods.length / 6));
  const marks = periods.length === 0 ? [] : [...new Set([...Array.from({ length: Math.ceil(periods.length / stride) }, (_, i) => i * stride), periods.length - 1])];
  const alertCount = props.histogram?.alerts.size ?? 0;

  return (
    <div className="map-timeline">
      <div className="map-timeline-row">
        <button
          type="button"
          className="map-playbtn"
          onClick={props.onTogglePlay}
          disabled={disabled || props.reducedMotion}
          aria-pressed={props.playing}
          aria-describedby={props.reducedMotion ? `${id}-motion` : undefined}
        >
          {props.playing ? <PauseGlyph size={12} /> : <PlayGlyph size={12} />} {props.playing ? t("pause") : t("play")}
        </button>
        <strong className="map-timeline-current num">{shortLabel}</strong>
        <div className="map-seg" role="group" aria-label={t("step")}>
          {props.steps.map((s) => (
            <button key={s} type="button" className="map-seg-btn" aria-pressed={props.step === s} onClick={() => props.onStep(s)}>
              {t(STEP_KEY[s])}
            </button>
          ))}
        </div>
        <div className="map-seg" role="group" aria-label={t("speed")}>
          {SPEEDS.map((s) => (
            <button key={s} type="button" className="map-seg-btn" aria-pressed={props.speed === s} aria-label={t("speedValue", { speed: s })} onClick={() => props.onSpeed(s)} disabled={props.reducedMotion}>
              <span aria-hidden="true">{s}×</span>
            </button>
          ))}
        </div>
        <span className="map-timeline-spacer" />
        {props.summary ? <span className="map-timeline-summary">{props.summary}</span> : null}
      </div>
      <div className="map-timeline-track">
        {props.histogram ? <Histogram periods={periods} index={Math.min(index, Math.max(0, periods.length - 1))} histogram={props.histogram} /> : null}
        <label htmlFor={`${id}-range`} className="sr-only">
          {t("aria")}
        </label>
        <input
          id={`${id}-range`}
          type="range"
          min={0}
          max={Math.max(0, periods.length - 1)}
          step={1}
          value={Math.min(index, Math.max(0, periods.length - 1))}
          disabled={disabled}
          aria-valuetext={longLabel}
          aria-describedby={props.histogram ? `${id}-histo` : undefined}
          onChange={(e) => props.onIndex(Number(e.target.value))}
          onKeyDown={(e) => {
            const next = indexAfterKey(e.key, index, periods.length);
            if (next !== null) {
              e.preventDefault();
              props.onIndex(next);
            }
          }}
        />
        {props.histogram ? (
          <p id={`${id}-histo`} className="sr-only">
            {t("histogram", { count: alertCount })}
          </p>
        ) : null}
        <div className="map-timeline-labels tiny num" aria-hidden="true">
          {marks.map((m) => (
            <span key={m}>{periods[m] ? periodTick(periods[m] as Period, props.step, locale) : ""}</span>
          ))}
        </div>
      </div>
      {props.histogram ? (
        <p className="map-histo-key tiny" aria-hidden="true">
          <span className="map-histo-key-in" /> {t("keyEntries")} <span className="map-histo-key-out" /> {t("keyExits")}
          {alertCount > 0 ? (
            <>
              {" "}
              <span className="map-histo-key-alert">▼</span> {t("keyAlert")}
            </>
          ) : null}
        </p>
      ) : null}
      {props.reducedMotion ? (
        <p id={`${id}-motion`} className="tiny map-timeline-note">
          {t("reducedMotion")}
        </p>
      ) : null}
      {/* Announced when the user moves the slider; silent while playing to avoid a flood of messages. */}
      <p className="sr-only" aria-live="polite">
        {props.playing || !current ? "" : t("announce", { period: longLabel })}
      </p>
    </div>
  );
}
