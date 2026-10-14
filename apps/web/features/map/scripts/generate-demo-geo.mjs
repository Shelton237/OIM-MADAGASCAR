/* global console */
// Generates the PROVISIONAL demonstration boundaries ("decoupage indicatif", not an official administrative dataset).
// Same construction as the approved mockup (docx/mdp-v2.html): a hand-placed island outline (COAST) is cut into regions by
// Voronoi cells around one seed per region (REG); coast and inner borders are made organic with a deterministic midpoint
// displacement, identical for two neighbouring cells so that borders match exactly.
// Output (apps/web/public/geo): demo-coast.geojson, demo-regions.geojson, demo-districts.geojson, demo-meta.json,
// and mocks/demo-units.json (test fixtures). Run: node features/map/scripts/generate-demo-geo.mjs
// The authoritative boundary file (source and vintage: open question Q15, R-GEO-4) replaces these files via the GeoProvider.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = join(here, "..", "..", "..");

const COAST = [[49.26,-11.95],[49.42,-12.15],[49.35,-12.28],[49.60,-12.45],[49.90,-12.75],[50.00,-13.00],[50.00,-13.37],[50.17,-13.80],[50.20,-14.27],[50.28,-14.65],[50.35,-14.90],[50.48,-15.27],[50.40,-15.60],[50.15,-15.98],[49.95,-15.85],[49.80,-15.60],[49.74,-15.45],[49.70,-15.70],[49.78,-16.00],[49.77,-16.17],[49.70,-16.50],[49.58,-16.92],[49.42,-17.38],[49.40,-17.80],[49.40,-18.15],[49.20,-18.70],[49.00,-19.30],[48.80,-19.90],[48.60,-20.50],[48.34,-21.23],[48.15,-21.70],[48.02,-22.13],[47.90,-22.50],[47.83,-22.82],[47.60,-23.35],[47.35,-23.90],[47.10,-24.40],[47.00,-24.80],[47.00,-25.03],[46.70,-25.17],[46.30,-25.25],[45.80,-25.45],[45.16,-25.58],[44.90,-25.35],[44.60,-25.20],[44.10,-25.02],[43.90,-24.70],[43.75,-24.30],[43.67,-23.80],[43.67,-23.35],[43.50,-22.90],[43.35,-22.40],[43.25,-22.00],[43.37,-21.75],[43.60,-21.30],[43.90,-20.80],[44.28,-20.28],[44.40,-19.80],[44.30,-19.30],[44.03,-18.70],[44.03,-18.06],[44.20,-17.50],[44.48,-16.74],[44.30,-16.40],[43.98,-16.18],[44.40,-16.05],[44.90,-16.10],[45.36,-16.10],[45.70,-15.95],[46.00,-16.05],[46.30,-16.25],[46.45,-15.95],[46.33,-15.72],[46.60,-15.60],[47.00,-15.50],[47.40,-15.30],[47.76,-14.63],[48.00,-14.30],[48.20,-13.90],[48.45,-13.68],[48.60,-13.40],[48.99,-13.19],[49.10,-12.80],[49.20,-12.40]];
const REG = [["Diana",48.95,-12.90],["Sava",49.80,-14.30],["Analanjirofo",49.60,-16.30],["Sofia",47.70,-15.10],["Boeny",46.30,-16.30],["Melaky",44.60,-17.80],["Betsiboka",46.70,-17.20],["Alaotra-Mangoro",48.40,-18.20],["Analamanga",47.55,-18.75],["Atsinanana",48.95,-19.20],["Bongolava",46.00,-18.50],["Itasy",46.80,-19.15],["Vakinankaratra",47.05,-19.90],["Menabe",44.90,-20.20],["Amoron'i Mania",47.05,-20.60],["Vatovavy",48.00,-21.30],["Haute Matsiatra",46.95,-21.70],["Atsimo-Atsinanana",47.40,-23.10],["Ihorombe",45.90,-22.60],["Atsimo-Andrefana",44.20,-23.00],["Anosy",46.60,-24.50],["Androy",45.40,-25.00]].map(([name, lon, lat], i) => ({ i, name, lon, lat }));
const PRIORITY = ["Analamanga", "Atsinanana", "Boeny", "Diana", "Atsimo-Andrefana"];

// Districts of the demonstration: limited to the Mahajanga area (region Boeny).
const DISTRICTS = [
  ["Mahajanga I", 46.32, -15.72],
  ["Mahajanga II", 46.5, -15.95],
  ["Marovoay", 46.65, -16.15],
  ["Ambato-Boeny", 46.7, -16.5],
  ["Mitsinjo", 45.9, -16.15],
  ["Soalala", 45.4, -16.3],
];

const SITES = [
  ["Aéroport", 46.43, -15.67],
  ["Parcage Aranta", 46.345, -15.715],
  ["Port Be", 46.31, -15.72],
  ["Quai Orange", 46.32, -15.74],
];

const LON0 = 42.9, LON1 = 50.8, LAT0 = -11.7, W = 620;
const K = Math.cos((-19 * Math.PI) / 180);
const sx = (lon) => ((lon - LON0) / (LON1 - LON0)) * W;
const sy = (lat) => ((LAT0 - lat) / ((LON1 - LON0) * K)) * W;
const lonOf = (x) => LON0 + (x / W) * (LON1 - LON0);
const latOf = (y) => LAT0 - (y * (LON1 - LON0) * K) / W;

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a += 0x6d2b79f5;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
/** Deterministic intermediate points between a and b (both excluded). */
function displace(a, b, seed, amp, depth) {
  const r = rng(seed);
  const out = [];
  const rec = (p, q, d, am) => {
    if (d === 0) return;
    const mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2, dx = q.x - p.x, dy = q.y - p.y;
    const len = Math.sqrt(dx * dx + dy * dy) || 1;
    const off = (r() - 0.5) * 2 * am * len;
    const m = { x: mx - (dy / len) * off, y: my + (dx / len) * off };
    rec(p, m, d - 1, am * 0.55);
    out.push(m);
    rec(m, q, d - 1, am * 0.55);
  };
  rec(a, b, depth, amp);
  return out;
}
const inter = (a, b) => a.filter((x) => b.includes(x));
function clipHalf(poly, a, b, key) {
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2, dx = b.x - a.x, dy = b.y - a.y;
  const f = (p) => (p.x - mx) * dx + (p.y - my) * dy;
  const o = [];
  for (let i = 0; i < poly.length; i++) {
    const P = poly[i], Q = poly[(i + 1) % poly.length];
    const fp = f(P), fq = f(Q);
    if (fp <= 0) o.push(P);
    if ((fp < 0 && fq > 0) || (fp > 0 && fq < 0)) {
      const t = fp / (fp - fq);
      o.push({ x: P.x + t * (Q.x - P.x), y: P.y + t * (Q.y - P.y), t: inter(P.t, Q.t).concat([key]) });
    }
  }
  return o;
}

// Coast, densified (shared by the silhouette and the cells).
const raw = COAST.map(([lon, lat]) => ({ x: sx(lon), y: sy(lat) }));
const outline = [];
raw.forEach((p, i) => {
  const q = raw[(i + 1) % raw.length];
  outline.push({ x: p.x, y: p.y, t: ["coast"] });
  displace(p, q, 7000 + i, 0.09, 2).forEach((m) => outline.push({ x: m.x, y: m.y, t: ["coast"] }));
});

const seeds = REG.map((r) => ({ x: sx(r.lon), y: sy(r.lat) }));
const CELLS = seeds.map((a, i) => {
  let p = outline.slice();
  for (let j = 0; j < seeds.length; j++) if (j !== i && p.length > 2) p = clipHalf(p, a, seeds[j], `${Math.min(i, j)}-${Math.max(i, j)}`);
  return p;
});

const edgeKey = (P, Q) => {
  const c = inter(P.t, Q.t).filter((x) => x !== "coast");
  return c.length ? c.sort()[0] : null;
};
/** Cell outline with organic inner borders, identical for the two neighbouring cells. */
function organic(p) {
  let pts = [];
  for (let i = 0; i < p.length; i++) {
    const P = p[i], Q = p[(i + 1) % p.length];
    pts.push(P);
    const k = edgeKey(P, Q);
    if (k) {
      let a = P, b = Q;
      const sw = a.x > b.x || (a.x === b.x && a.y > b.y);
      if (sw) [a, b] = [Q, P];
      const seed = hash(`${k}:${a.x.toFixed(0)},${a.y.toFixed(0)}-${b.x.toFixed(0)},${b.y.toFixed(0)}`);
      const mid = displace(a, b, seed, 0.11, 3);
      if (sw) mid.reverse();
      pts = pts.concat(mid);
    }
  }
  return pts;
}

const round = (n) => Math.round(n * 1e4) / 1e4;
const toLonLat = (pts) => pts.map((q) => [round(lonOf(q.x)), round(latOf(q.y))]);
const closeRing = (ring) => [...ring, ring[0]];
const polygon = (pts) => {
  const ring = toLonLat(pts);
  // GeoJSON exterior rings are counter-clockwise (right-hand rule): the planar y axis points down, so reverse as needed.
  let area = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i], [x2, y2] = ring[(i + 1) % ring.length];
    area += x1 * y2 - x2 * y1;
  }
  return { type: "Polygon", coordinates: [closeRing(area < 0 ? ring.reverse() : ring)] };
};
function centroidOf(ring) {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i], [x2, y2] = ring[(i + 1) % ring.length];
    const f = x1 * y2 - x2 * y1;
    a += f; cx += (x1 + x2) * f; cy += (y1 + y2) * f;
  }
  return [round(cx / (3 * a)), round(cy / (3 * a))];
}
const strip = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "");
const slug = (s) => strip(s).toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-+|-+$/g, "");

const meta = {
  provisional: true,
  source: "Découpage indicatif de démonstration (silhouette et régions de la maquette, cellules de Voronoï)",
  vintage: "demo-2026",
  note: "Not an administrative dataset. Replace with the authoritative boundary file once question Q15 is answered (R-GEO-4).",
  levels: ["region", "district"],
};
const fc = (features, name) => ({ type: "FeatureCollection", name, metadata: meta, features });

const regionPolys = CELLS.map((c) => organic(c));
const units = { districts: [], regions: [], sites: [], alertDistrictCode: "" };

const regionFeatures = REG.map((r, i) => {
  const geometry = polygon(regionPolys[i]);
  const code = `MG-${slug(r.name)}`;
  const priority = PRIORITY.includes(r.name);
  // Label and arc anchor of the mockup: mean of the vertices of the Voronoi cell (before the inner borders are made organic).
  const cell = CELLS[i];
  const anchor = [round(lonOf(cell.reduce((a, q) => a + q.x, 0) / cell.length)), round(latOf(cell.reduce((a, q) => a + q.y, 0) / cell.length))];
  units.regions.push({ code, name: r.name, centroid: centroidOf(geometry.coordinates[0]), priority });
  return { type: "Feature", properties: { code, name: r.name, level: "region", priority, anchor }, geometry };
});

// Districts: sub-cells of region Boeny around the district seeds.
const boenyIndex = REG.findIndex((r) => r.name === "Boeny");
const boenyCode = `MG-${slug("Boeny")}`;
const dSeeds = DISTRICTS.map(([, lon, lat]) => ({ x: sx(lon), y: sy(lat) }));
const districtFeatures = [];
DISTRICTS.forEach(([name], i) => {
  let p = regionPolys[boenyIndex].map((q) => ({ x: q.x, y: q.y, t: ["edge"] }));
  for (let j = 0; j < dSeeds.length; j++) if (j !== i && p.length > 2) p = clipHalf(p, dSeeds[i], dSeeds[j], `d${Math.min(i, j)}-${Math.max(i, j)}`);
  if (p.length < 3) return;
  const geometry = polygon(p);
  const code = `MG-${slug(name)}`;
  const ring = geometry.coordinates[0];
  units.districts.push({ code, name, regionCode: boenyCode, centroid: centroidOf(ring) });
  districtFeatures.push({ type: "Feature", properties: { code, name, level: "district", parentCode: boenyCode }, geometry });
});

const near = (lon, lat) =>
  units.districts.reduce((b, d) => (Math.hypot(d.centroid[0] - lon, d.centroid[1] - lat) < Math.hypot(b.centroid[0] - lon, b.centroid[1] - lat) ? d : b));
units.alertDistrictCode = near(SITES[0][1], SITES[0][2]).code;
SITES.forEach(([name, lon, lat], i) => {
  units.sites.push({ id: `DEMO-S-${String(i + 1).padStart(3, "0")}`, name, unitCode: near(lon, lat).code, lon, lat });
});

const coastFeature = { type: "Feature", properties: { name: "Madagascar", level: "country" }, geometry: polygon(outline) };

const outDir = join(webRoot, "public", "geo");
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "demo-coast.geojson"), JSON.stringify(fc([coastFeature], "demo-coast")));
writeFileSync(join(outDir, "demo-regions.geojson"), JSON.stringify(fc(regionFeatures, "demo-region")));
writeFileSync(join(outDir, "demo-districts.geojson"), JSON.stringify(fc(districtFeatures, "demo-district")));
// The geographic context (neighbouring land, main cities) is a separate, hand-maintained file: docs/runbooks/carte-contexte.md.
writeFileSync(join(outDir, "demo-meta.json"), JSON.stringify({ ...meta, landUrl: "/geo/demo-coast.geojson", contextUrl: "/geo/demo-context.geojson" }, null, 2) + "\n");
writeFileSync(join(here, "..", "mocks", "demo-units.json"), JSON.stringify(units, null, 1) + "\n");
console.log(`regions=${regionFeatures.length} districts=${districtFeatures.length} sites=${units.sites.length} alert=${units.alertDistrictCode}`);
