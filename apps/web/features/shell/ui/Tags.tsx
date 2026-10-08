import type { ReactNode } from "react";
import { CheckGlyph, CircleGlyph, CrossGlyph, InfoGlyph, WarningGlyph } from "./Glyph";

export type Tone = "success" | "warning" | "info" | "neutral" | "danger";

function ToneGlyph({ tone }: { tone: Tone }) {
  if (tone === "success") return <CheckGlyph />;
  if (tone === "warning") return <WarningGlyph />;
  if (tone === "info") return <InfoGlyph />;
  if (tone === "danger") return <CrossGlyph />;
  return <CircleGlyph />;
}

/** Status tag: word plus a distinct glyph per tone, so colour never carries the information alone (R-NF-20). */
export function StatusTag({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span className="ui-tag" data-tone={tone}>
      <span aria-hidden="true" className="ui-glyph-wrap">
        <ToneGlyph tone={tone} />
      </span>
      <span>{children}</span>
    </span>
  );
}

/** Contextual banner (administration mode, provisional data). Role "note" so it is not announced as an alert. */
export function Banner({ tone = "info", icon, children }: { tone?: Tone; icon?: ReactNode; children: ReactNode }) {
  return (
    <div className="ui-banner" data-tone={tone} role="note">
      <span aria-hidden="true" className="ui-glyph-wrap">
        {icon ?? <ToneGlyph tone={tone} />}
      </span>
      <div>{children}</div>
    </div>
  );
}
