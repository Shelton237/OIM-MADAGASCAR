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

export function PlusGlyph(props: { size?: number }) {
  return (
    <Svg {...props}>
      <path d="M12 5v14M5 12h14" />
    </Svg>
  );
}

export function EditGlyph(props: { size?: number }) {
  return (
    <Svg {...props}>
      <path d="M4 20h4l10.5-10.5a2.1 2.1 0 0 0-3-3L5 17z" />
      <path d="M13.5 8.5l3 3" />
    </Svg>
  );
}

export function TrashGlyph(props: { size?: number }) {
  return (
    <Svg {...props}>
      <path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 12.5h9l1-12.5" />
      <path d="M10 11v5M14 11v5" />
    </Svg>
  );
}

export function SendGlyph(props: { size?: number }) {
  return (
    <Svg {...props}>
      <path d="M20.5 3.5L3.5 10.5l6.5 3 3 6.5z" />
      <path d="M10 13.5l4-4" />
    </Svg>
  );
}

export function KeyGlyph(props: { size?: number }) {
  return (
    <Svg {...props}>
      <circle cx="8" cy="15" r="4" />
      <path d="M11 12l8.5-8.5M16 7l3 3M13.5 9.5l2 2" />
    </Svg>
  );
}

export function UsersGlyph(props: { size?: number }) {
  return (
    <Svg {...props}>
      <circle cx="9" cy="8" r="3.5" />
      <path d="M2.5 20c.6-3.6 3.2-5.5 6.5-5.5s5.9 1.9 6.5 5.5" />
      <path d="M16 4.8a3.5 3.5 0 0 1 0 6.4M18.5 14.8c1.7.8 2.7 2.5 3 5.2" />
    </Svg>
  );
}

export function ShieldGlyph(props: { size?: number }) {
  return (
    <Svg {...props}>
      <path d="M12 3l7.5 3v5.5c0 4.5-3 8-7.5 9.5-4.5-1.5-7.5-5-7.5-9.5V6z" />
    </Svg>
  );
}

export function ArchiveGlyph(props: { size?: number }) {
  return (
    <Svg {...props}>
      <rect x="3" y="4" width="18" height="5" rx="1" />
      <path d="M5 9v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9M10 13h4" />
    </Svg>
  );
}

export function RestoreGlyph(props: { size?: number }) {
  return (
    <Svg {...props}>
      <path d="M4 12a8 8 0 1 0 2.5-5.8M4 4v4h4" />
    </Svg>
  );
}

export function OpenGlyph(props: { size?: number }) {
  return (
    <Svg {...props}>
      <path d="M9 6l6 6-6 6" />
    </Svg>
  );
}
