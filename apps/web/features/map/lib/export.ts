import type { Legend } from "./classify";
import { FALLBACK_MAP_COLORS, colorForSlot } from "./palette";
import type { ReferenceCircle } from "./symbols";

/** PNG export (R-MP-8): the current view with legend, source/vintage and timestamp burnt in, always in the light theme. */
export function exportFileName(indicatorId: string, periodStart: string): string {
  const safe = indicatorId.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "map";
  return `mdp-map-${safe}-${periodStart}.png`;
}

export interface ExportLegendInput {
  title: string;
  subtitle: string;
  unit: string;
  legend: Legend | null;
  references: ReferenceCircle[];
  noDataLabel: string;
  circlesLabel: string;
  provisionalLabel: string | null;
  boundariesLabel: string;
  generatedLabel: string;
  formatNumber: (n: number) => string;
}

/** Text lines (top to bottom) drawn in the bottom-left legend box; exported for testing. */
export function exportTextLines(input: ExportLegendInput): string[] {
  const lines = [input.title, input.subtitle];
  if (input.provisionalLabel) lines.push(input.provisionalLabel);
  lines.push(input.boundariesLabel, input.generatedLabel);
  return lines;
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

/** Draws the legend panel, the logo (blue version, light background) and the timestamp over a map snapshot. */
export async function composeExportCanvas(map: HTMLCanvasElement, input: ExportLegendInput, logoUrl = "/brand/iom-logo-75-blue.svg"): Promise<HTMLCanvasElement> {
  // Always the light theme: values of the light tokens (palette.ts mirrors tokens.css).
  const colors = FALLBACK_MAP_COLORS;
  const out = document.createElement("canvas");
  out.width = map.width;
  out.height = map.height;
  const ctx = out.getContext("2d");
  if (!ctx) return map;
  ctx.drawImage(map, 0, 0);
  const scale = map.width / Math.max(1, map.clientWidth || map.width);
  const px = (n: number) => Math.round(n * scale);
  const font = (size: number, weight = 400) => `${weight} ${px(size)}px "Manrope Variable", Manrope, Arial, sans-serif`;

  const lines = exportTextLines(input);
  const swatchCount = input.legend?.classes.length ?? 0;
  const boxW = px(Math.max(300, swatchCount * 54 + 24));
  const boxH = px(28 + lines.length * 17 + 70 + (input.references.length ? 70 : 0));
  const x = px(12);
  const y = out.height - boxH - px(12);
  ctx.globalAlpha = 0.94;
  ctx.fillStyle = colors.surface;
  ctx.fillRect(x, y, boxW, boxH);
  ctx.globalAlpha = 1;
  ctx.strokeStyle = colors.nodata;
  ctx.lineWidth = 1;
  ctx.strokeRect(x, y, boxW, boxH);

  let cursor = y + px(22);
  ctx.fillStyle = colors.labelInk;
  lines.forEach((line, i) => {
    ctx.font = font(i === 0 ? 14 : 12, i === 0 ? 700 : 400);
    ctx.fillText(line, x + px(12), cursor);
    cursor += px(17);
  });

  cursor += px(4);
  if (input.legend) {
    const w = px(50);
    input.legend.classes.forEach((cls, i) => {
      const sx = x + px(12) + i * (w + px(4));
      ctx.fillStyle = colorForSlot(colors, cls.slot);
      ctx.fillRect(sx, cursor, w, px(14));
      ctx.fillStyle = colors.ink2;
      ctx.font = font(11);
      ctx.fillText(input.formatNumber(cls.from), sx, cursor + px(28));
    });
    const lastX = x + px(12) + input.legend.classes.length * (w + px(4));
    ctx.fillText(input.formatNumber(input.legend.max), lastX - px(4), cursor + px(28));
  }
  cursor += px(42);
  ctx.fillStyle = colors.nodata;
  ctx.fillRect(x + px(12), cursor, px(14), px(14));
  ctx.fillStyle = colors.ink2;
  ctx.font = font(11);
  ctx.fillText(input.noDataLabel, x + px(32), cursor + px(11));

  if (input.references.length) {
    cursor += px(22);
    let cx = x + px(12);
    for (const ref of input.references) {
      const r = ref.radius * scale * 0.6;
      ctx.beginPath();
      ctx.arc(cx + r, cursor + r, r, 0, Math.PI * 2);
      ctx.globalAlpha = 0.6;
      ctx.fillStyle = colors.poeFill;
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.strokeStyle = colors.poeStroke;
      ctx.lineWidth = px(1.5);
      ctx.stroke();
      ctx.fillStyle = colors.ink2;
      ctx.fillText(input.formatNumber(ref.value), cx + r * 2 + px(4), cursor + r + px(4));
      cx += r * 2 + px(52);
    }
    cursor += px(34);
    ctx.fillStyle = colors.ink2;
    ctx.fillText(input.circlesLabel, x + px(12), cursor);
  }

  const logo = await loadImage(logoUrl);
  if (logo) {
    const h = px(32);
    const w = (logo.width / Math.max(1, logo.height)) * h || h * 4;
    ctx.globalAlpha = 0.94;
    ctx.fillStyle = colors.surface;
    ctx.fillRect(out.width - w - px(24), px(12), w + px(24), h + px(16));
    ctx.globalAlpha = 1;
    ctx.drawImage(logo, out.width - w - px(12), px(20), w, h);
  }
  return out;
}

export function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), "image/png"));
}

export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
