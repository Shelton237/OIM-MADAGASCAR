import type { ReactNode } from "react";

export type Tone = "success" | "warning" | "info" | "neutral" | "danger";

const GLYPH: Record<Tone, string> = {
  success: "✓", // check
  warning: "▲", // triangle
  info: "◆", // diamond
  neutral: "○", // empty circle
  danger: "✕", // cross
};

/** Status tag: word plus a distinct glyph per tone, so colour never carries the information alone (R-NF-20). */
export function StatusTag({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span className="ui-tag" data-tone={tone}>
      <span aria-hidden="true">{GLYPH[tone]}</span>
      <span>{children}</span>
    </span>
  );
}

/** Contextual banner (administration mode, provisional data). Role "note" so it is not announced as an alert. */
export function Banner({ tone = "info", children }: { tone?: Tone; children: ReactNode }) {
  return (
    <div className="ui-banner" data-tone={tone} role="note">
      <span aria-hidden="true">{GLYPH[tone]}</span>
      <div>{children}</div>
    </div>
  );
}
