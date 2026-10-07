/* global console */
// Generates the SYNTHETIC demonstration boundaries (not an official administrative dataset).
// A coarse hand-drawn island outline is cut by a regular grid: cells become "demo districts",
// blocks of 3 x 3 cells become "demo regions". Run: node features/map/scripts/generate-demo-geo.mjs
// The real boundary file (source and vintage: open question Q15, R-GEO-4) replaces these files via the GeoProvider.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = join(here, "..", "..", "..");

// Coarse outline, [lon, lat], clockwise from the northern tip. Indicative only.
const OUTLINE = [
  [49.27, -11.95], [49.55, -12.45], [49.95, -13.2], [50.2, -14.2], [50.3, -14.95], [49.95, -15.3],
  [49.75, -15.5], [49.75, -16.2], [49.5, -17.1], [49.4, -18.15], [49.1, -19.1], [48.8, -19.95],
  [48.35, -21.2], [48.0, -22.15], [47.8, -22.85], [47.6, -23.4], [47.2, -24.5], [47.0, -25.05],
  [46.2, -25.25], [45.15, -25.6], [44.4, -25.35], [43.95, -24.7], [43.65, -23.7], [43.55, -22.6],
  [43.3, -21.75], [43.9, -21.1], [44.3, -20.3], [44.0, -19.5], [44.0, -18.1], [44.5, -16.7],
  [45.35, -16.0], [46.3, -15.7], [46.9, -15.3], [47.5, -14.75], [47.9, -14.4], [48.2, -13.8],
  [48.5, -13.45], [48.9, -13.1], [49.2, -12.3],
];

const CELL = 0.9;
const BLOCK = 3;
const ORIGIN = [43.2, -26.0]; // lower-left corner of the grid

function areaRing(r) {
  let a = 0;
  for (let i = 0; i < r.length; i++) {
    const [x1, y1] = r[i];
    const [x2, y2] = r[(i + 1) % r.length];
    a += x1 * y2 - x2 * y1;
  }
  return a / 2;
}

function centroid(r) {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < r.length; i++) {
    const [x1, y1] = r[i];
    const [x2, y2] = r[(i + 1) % r.length];
    const f = x1 * y2 - x2 * y1;
    a += f; cx += (x1 + x2) * f; cy += (y1 + y2) * f;
  }
  a /= 2;
  return [cx / (6 * a), cy / (6 * a)];
}

// Sutherland-Hodgman clip of a polygon against an axis-aligned rectangle.
function clip(poly, [x0, y0, x1, y1]) {
  const edges = [
    [(p) => p[0] >= x0, (a, b) => [x0, a[1] + ((b[1] - a[1]) * (x0 - a[0])) / (b[0] - a[0])]],
    [(p) => p[0] <= x1, (a, b) => [x1, a[1] + ((b[1] - a[1]) * (x1 - a[0])) / (b[0] - a[0])]],
    [(p) => p[1] >= y0, (a, b) => [a[0] + ((b[0] - a[0]) * (y0 - a[1])) / (b[1] - a[1]), y0]],
    [(p) => p[1] <= y1, (a, b) => [a[0] + ((b[0] - a[0]) * (y1 - a[1])) / (b[1] - a[1]), y1]],
  ];
  let out = poly;
  for (const [inside, cut] of edges) {
    const input = out;
    out = [];
    for (let i = 0; i < input.length; i++) {
      const cur = input[i];
      const prev = input[(i + input.length - 1) % input.length];
      if (inside(cur)) {
        if (!inside(prev)) out.push(cut(prev, cur));
        out.push(cur);
      } else if (inside(prev)) out.push(cut(prev, cur));
    }
    if (out.length === 0) return [];
  }
  return out;
}

const round = (n) => Math.round(n * 1e4) / 1e4;
const close = (r) => [...r.map(([x, y]) => [round(x), round(y)]), [round(r[0][0]), round(r[0][1])]];
const pad = (n, w) => String(n).padStart(w, "0");

const cols = Math.ceil((51 - ORIGIN[0]) / CELL);
const rows = Math.ceil((-11.5 - ORIGIN[1]) / CELL);

const districts = [];
const regionsMap = new Map();
const units = { districts: [], regions: [], sites: [] };
let n = 0;
for (let j = rows - 1; j >= 0; j--) {
  for (let i = 0; i < cols; i++) {
    const box = [ORIGIN[0] + i * CELL, ORIGIN[1] + j * CELL, ORIGIN[0] + (i + 1) * CELL, ORIGIN[1] + (j + 1) * CELL];
    const ring = clip(OUTLINE, box);
    if (ring.length < 3 || Math.abs(areaRing(ring)) < 0.03) continue;
    n += 1;
    const rKey = `${Math.floor(i / BLOCK)}-${Math.floor(j / BLOCK)}`;
    if (!regionsMap.has(rKey)) regionsMap.set(rKey, { key: rKey, box: [ORIGIN[0] + Math.floor(i / BLOCK) * CELL * BLOCK, ORIGIN[1] + Math.floor(j / BLOCK) * CELL * BLOCK, ORIGIN[0] + (Math.floor(i / BLOCK) + 1) * CELL * BLOCK, ORIGIN[1] + (Math.floor(j / BLOCK) + 1) * CELL * BLOCK] });
    regionsMap.get(rKey).districtCount = (regionsMap.get(rKey).districtCount ?? 0) + 1;
    districts.push({ n, rKey, ring, i, j });
  }
}

const regionKeys = [...regionsMap.keys()].sort();
const regionCode = (key) => `DEMO-R-${pad(regionKeys.indexOf(key) + 1, 2)}`;

const districtFeatures = districts.map((d) => {
  const code = `DEMO-D-${pad(d.n, 3)}`;
  const c = centroid(d.ring);
  units.districts.push({ code, name: `D-${pad(d.n, 3)}`, regionCode: regionCode(d.rKey), centroid: [round(c[0]), round(c[1])], i: d.i, j: d.j });
  return {
    type: "Feature",
    properties: { code, name: `D-${pad(d.n, 3)}`, level: "district", parentCode: regionCode(d.rKey) },
    geometry: { type: "Polygon", coordinates: [close(d.ring)] },
  };
});

const regionFeatures = regionKeys.map((key) => {
  const r = regionsMap.get(key);
  const ring = clip(OUTLINE, r.box);
  const code = regionCode(key);
  const c = centroid(ring);
  units.regions.push({ code, name: `R-${code.slice(-2)}`, centroid: [round(c[0]), round(c[1])] });
  return {
    type: "Feature",
    properties: { code, name: `R-${code.slice(-2)}`, level: "region" },
    geometry: { type: "Polygon", coordinates: [close(ring)] },
  };
});

// Monitoring sites: four around a north-western port city (alert story), others spread over the island.
const near = (lon, lat) => units.districts.reduce((best, d) => (Math.hypot(d.centroid[0] - lon, d.centroid[1] - lat) < Math.hypot(best.centroid[0] - lon, best.centroid[1] - lat) ? d : best));
const alertDistrict = near(46.3, -15.7);
const siteSeeds = [
  [46.25, -15.75, alertDistrict], [46.5, -15.6, alertDistrict], [46.1, -15.9, alertDistrict], [46.4, -15.8, alertDistrict],
];
units.districts.forEach((d, idx) => {
  if (d.code !== alertDistrict.code && idx % 7 === 3) siteSeeds.push([d.centroid[0], d.centroid[1], d]);
});
siteSeeds.forEach(([lon, lat, d], idx) => {
  units.sites.push({ id: `DEMO-S-${pad(idx + 1, 3)}`, name: `Site ${pad(idx + 1, 3)}`, unitCode: d.code, lon: round(lon), lat: round(lat) });
});
units.alertDistrictCode = alertDistrict.code;

const meta = {
  provisional: true,
  source: "Synthetic demonstration boundaries (hand-drawn outline cut by a grid)",
  vintage: "demo-2026",
  note: "Not an administrative dataset. Replace with the authoritative boundary file once question Q15 is answered (R-GEO-4).",
  levels: ["region", "district"],
};

const fc = (features, level) => ({ type: "FeatureCollection", name: `demo-${level}`, metadata: meta, features });
const outDir = join(webRoot, "public", "geo");
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "demo-districts.geojson"), JSON.stringify(fc(districtFeatures, "district")));
writeFileSync(join(outDir, "demo-regions.geojson"), JSON.stringify(fc(regionFeatures, "region")));
writeFileSync(join(outDir, "demo-meta.json"), JSON.stringify(meta, null, 2) + "\n");
writeFileSync(join(here, "..", "mocks", "demo-units.json"), JSON.stringify(units, null, 1) + "\n");
console.log(`districts=${districtFeatures.length} regions=${regionFeatures.length} sites=${units.sites.length} alert=${alertDistrict.code}`);
