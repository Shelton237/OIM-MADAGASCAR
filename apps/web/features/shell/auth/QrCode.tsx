"use client";

import { useMemo } from "react";
import { encodeQr, qrPath } from "./qr";

/**
 * Inline SVG QR code, computed in the browser (the secret never travels further than the enrolment answer).
 *
 * The symbol is an optical code, not interface chrome: scanners expect dark modules on a light background whatever
 * the theme (an inverted symbol is not read by every authenticator application), so the two colours are the
 * fixed black and white of the standard rather than theme tokens. The frame around it uses the tokens.
 */
export function QrCode({ value, label, size = 196 }: { value: string; label: string; size?: number }) {
  const drawn = useMemo(() => qrPath(encodeQr(value)), [value]);
  return (
    <svg className="mfa-qr" role="img" aria-label={label} viewBox={drawn.viewBox} width={size} height={size} shapeRendering="crispEdges" data-testid="mfa-qr">
      <rect width="100%" height="100%" fill="white" />
      <path d={drawn.path} fill="black" />
    </svg>
  );
}
