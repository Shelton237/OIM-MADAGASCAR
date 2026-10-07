import { COLORS, type MapTheme } from "./palette";

/** Small raster images the style needs (hatch for "no data", dotted ring for provisional circles); drawn on the fly, no asset to host. */
function context(size: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  return ctx ? { canvas, ctx } : null;
}

export function createHatchImage(theme: MapTheme): ImageData | null {
  const made = context(8);
  if (!made) return null;
  const { ctx } = made;
  const c = COLORS[theme];
  ctx.fillStyle = c.land;
  ctx.fillRect(0, 0, 8, 8);
  ctx.strokeStyle = c.hatch;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(-1, 9);
  ctx.lineTo(9, -1);
  ctx.moveTo(-1, 1);
  ctx.lineTo(1, -1);
  ctx.moveTo(7, 9);
  ctx.lineTo(9, 7);
  ctx.stroke();
  return ctx.getImageData(0, 0, 8, 8);
}

export function createRingImage(theme: MapTheme): ImageData | null {
  const made = context(64);
  if (!made) return null;
  const { ctx } = made;
  ctx.strokeStyle = COLORS[theme].warnInk;
  ctx.lineWidth = 3;
  ctx.setLineDash([2, 5]);
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.arc(32, 32, 29, 0, Math.PI * 2);
  ctx.stroke();
  return ctx.getImageData(0, 0, 64, 64);
}
