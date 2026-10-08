import type { SVGProps } from "react";

/** Small inline SVG icons for tags and banners (no icon font, no text symbols). Decorative: the text next to them carries the meaning. */
function Svg({ size = 14, ...props }: SVGProps<SVGSVGElement> & { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className="ui-glyph"
      {...props}
    />
  );
}

export function CheckGlyph(props: { size?: number }) {
  return (
    <Svg {...props}>
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    </Svg>
  );
}

export function WarningGlyph(props: { size?: number }) {
  return (
    <Svg {...props}>
      <path d="M12 3.5l9.5 16.5h-19z" />
      <path d="M12 10v4.5M12 17.4v.1" />
    </Svg>
  );
}

export function InfoGlyph(props: { size?: number }) {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5.5M12 7.6v.1" />
    </Svg>
  );
}

export function LockGlyph(props: { size?: number }) {
  return (
    <Svg {...props}>
      <rect x="5" y="11" width="14" height="9" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </Svg>
  );
}

export function CircleGlyph(props: { size?: number }) {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="8" />
    </Svg>
  );
}

export function CrossGlyph(props: { size?: number }) {
  return (
    <Svg {...props}>
      <path d="M6 6l12 12M18 6L6 18" />
    </Svg>
  );
}

export function PlayGlyph(props: { size?: number }) {
  return (
    <Svg {...props} fill="currentColor" strokeWidth="1.5">
      <path d="M7 4.5v15l12-7.5z" />
    </Svg>
  );
}

export function CopyGlyph(props: { size?: number }) {
  return (
    <Svg {...props}>
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15V6a2 2 0 0 1 2-2h9" />
    </Svg>
  );
}

export function PauseGlyph(props: { size?: number }) {
  return (
    <Svg {...props} fill="currentColor" strokeWidth="1.5">
      <path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" />
    </Svg>
  );
}
