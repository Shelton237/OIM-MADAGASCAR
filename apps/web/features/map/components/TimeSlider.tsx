"use client";

import { useId } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { TimeStep } from "../api/types";
import { indexAfterKey, periodLabel, SPEEDS, type Period, type Speed } from "../lib/timeline";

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
  const shortLabel = current ? periodLabel(current, props.step, locale) : "";

  return (
    <div className="map-timeline">
      <button
        type="button"
        className="ui-btn"
        onClick={props.onTogglePlay}
        disabled={disabled || props.reducedMotion}
        aria-pressed={props.playing}
        aria-describedby={props.reducedMotion ? `${id}-motion` : undefined}
      >
        <span aria-hidden="true">{props.playing ? "❚❚" : "▶"}</span> {props.playing ? t("pause") : t("play")}
      </button>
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
        <div className="map-timeline-labels tiny" aria-hidden="true">
          <span>{periods[0] ? periodLabel(periods[0], props.step, locale) : ""}</span>
          <strong className="map-timeline-current">{shortLabel}</strong>
          <span>{periods.length ? periodLabel(periods[periods.length - 1] as Period, props.step, locale) : ""}</span>
        </div>
      </div>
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
