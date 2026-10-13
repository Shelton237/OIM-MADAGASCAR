"use client";

import { useId, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { TimeStep } from "../api/types";
import { indexAfterKey, periodLabel, periodTick, SPEEDS, type Period, type Speed } from "../lib/timeline";
import { PauseGlyph, PlayGlyph } from "@/features/shell/ui/Glyph";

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
}

const STEP_KEY = { day: "stepDay", week: "stepWeek", month: "stepMonth" } as const;

/** Time slider (R-MP-6). Keys: arrows +-1 period, Page keys +-7, Home and End. Playback is off under reduced motion. */
export function TimeSlider(props: TimeSliderProps) {
  const t = useTranslations("map.timeline");
  const locale = useLocale();
  const id = useId();
  const { periods, index } = props;
  const current = periods[index];
  const disabled = props.disabled || periods.length === 0;
  const longLabel = current ? periodLabel(current, props.step, locale, true) : "";
  const shortLabel = current ? periodTick(current, props.step, locale) : "";

  const stride = props.step === "day" ? 21 : props.step === "week" ? 3 : 1;
  const marks = periods.length === 0 ? [] : [...Array.from({ length: Math.ceil((periods.length - 1) / stride) }, (_, i) => i * stride), periods.length - 1];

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
        <span className="map-timeline-spacer" />
        {props.summary ? <span className="map-timeline-summary">{props.summary}</span> : null}
        <details className="map-timeline-opts">
          <summary>{t("options")}</summary>
          <div className="map-timeline-optbody">
            <div className="ui-field map-timeline-select">
              <label className="ui-label" htmlFor={`${id}-step`}>
                {t("step")}
              </label>
              <select id={`${id}-step`} className="ui-input" value={props.step} onChange={(e) => props.onStep(e.target.value as TimeStep)}>
                {props.steps.map((s) => (
                  <option key={s} value={s}>
                    {t(STEP_KEY[s])}
                  </option>
                ))}
              </select>
            </div>
            <div className="ui-field map-timeline-select">
              <label className="ui-label" htmlFor={`${id}-speed`}>
                {t("speed")}
              </label>
              <select id={`${id}-speed`} className="ui-input" value={props.speed} onChange={(e) => props.onSpeed(Number(e.target.value) as Speed)}>
                {SPEEDS.map((s) => (
                  <option key={s} value={s}>
                    {s}×
                  </option>
                ))}
              </select>
            </div>
          </div>
        </details>
      </div>
      <div className="map-timeline-track">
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
          onChange={(e) => props.onIndex(Number(e.target.value))}
          onKeyDown={(e) => {
            const next = indexAfterKey(e.key, index, periods.length);
            if (next !== null) {
              e.preventDefault();
              props.onIndex(next);
            }
          }}
        />
        <div className="map-timeline-labels tiny num" aria-hidden="true">
          {marks.map((m) => (
            <span key={m}>{periods[m] ? periodTick(periods[m] as Period, props.step, locale) : ""}</span>
          ))}
        </div>
      </div>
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
