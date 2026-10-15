import type PizZip from "pizzip";
import { CHART_MARKER_RE, type ChartSpec } from "./charts";
import { chartRelsXml, chartSpaceXml, chartWorkbook, CT_CHART, CT_XLSX, NS_A, NS_C, NS_PKG_REL, NS_R, REL_CHART, xmlEscape } from "./chart-xml";
import { FIG_MARKER, TAB_MARKER } from "./template";

/**
 * PresentationML side of the report engine (ADR-0024). After docxtemplater has filled the slides:
 *
 * - `embedChartsPptx`: a shape (`p:sp`, text box or rectangle) whose text is a chart marker (`__MDP_CHART_n__`, the
 *   value written for a `{chart.*}` tag) is replaced by a native chart frame (`p:graphicFrame`) of the same position
 *   and size, with its chart part (`ppt/charts/chartN.xml`, cached values), the embedded workbook ("Edit data" works
 *   in PowerPoint), the slide relationship and the content types. The chart has no background of its own, so the
 *   slide design shows through. A marker outside a shape (table cell, notes, layout) is removed.
 * - `stampDraftPptx`: a text box on every slide when the figures include provisional data (R-RP-8): a slide has no
 *   header where a `{data.notice}` could live, and a deck is shown page by page.
 * - `slideOrder`: the slides in presentation order, for the automatic numbering of figures and tables.
 *
 * Only adds parts and rewrites the slides; nothing else of the template is touched. Deterministic.
 */

const TYPES = "[Content_Types].xml";
const SLIDE_RE = /^ppt\/slides\/slide(\d+)\.xml$/;

function nextFree(zip: PizZip, pattern: RegExp): number {
  let max = 0;
  for (const name of Object.keys(zip.files)) {
    const m = pattern.exec(name);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max + 1;
}

function addOverride(types: string, partName: string, contentType: string): string {
  if (types.includes(`PartName="${partName}"`)) return types;
  return types.replace(/<\/Types>\s*$/, `<Override PartName="${partName}" ContentType="${contentType}"/></Types>`);
}

function addDefault(types: string, extension: string, contentType: string): string {
  if (new RegExp(`Extension="${extension}"`, "i").test(types)) return types;
  return types.replace(/(<Types\b[^>]*>)/, `$1<Default Extension="${extension}" ContentType="${contentType}"/>`);
}

function ensureSlideNamespaces(xml: string): string {
  return xml.replace(/<p:sld\b[^>]*>/, (tag) => {
    let out = tag;
    if (!/\sxmlns:a=/.test(out)) out = out.replace(/>$/, ` xmlns:a="${NS_A}">`);
    if (!/\sxmlns:r=/.test(out)) out = out.replace(/>$/, ` xmlns:r="${NS_R}">`);
    return out;
  });
}

/** Slide part names in presentation order (p:sldIdLst), falling back to the file numbers. */
export function slideOrder(zip: PizZip): string[] {
  const all = Object.keys(zip.files)
    .filter((n) => SLIDE_RE.test(n))
    .sort((a, b) => Number(SLIDE_RE.exec(a)![1]) - Number(SLIDE_RE.exec(b)![1]));
  const pres = zip.file("ppt/presentation.xml")?.asText();
  const rels = zip.file("ppt/_rels/presentation.xml.rels")?.asText();
  if (!pres || !rels) return all;
  const targets = new Map<string, string>();
  for (const m of rels.matchAll(/<Relationship\b[^>]*\bId="([^"]+)"[^>]*\bTarget="([^"]+)"/g)) targets.set(m[1] as string, m[2] as string);
  for (const m of rels.matchAll(/<Relationship\b[^>]*\bTarget="([^"]+)"[^>]*\bId="([^"]+)"/g)) targets.set(m[2] as string, m[1] as string);
  const ordered: string[] = [];
  for (const m of pres.matchAll(/<p:sldId\b[^>]*\br:id="([^"]+)"/g)) {
    const target = targets.get(m[1] as string);
    if (!target) continue;
    const name = `ppt/${target.replace(/^\.\.\//, "").replace(/^\//, "")}`.replace(/^ppt\/ppt\//, "ppt/");
    if (zip.file(name) && !ordered.includes(name)) ordered.push(name);
  }
  for (const n of all) if (!ordered.includes(n)) ordered.push(n);
  return ordered;
}

/** Slide size from presentation.xml (EMU); A4 portrait when it cannot be read. */
export function slideSize(zip: PizZip): { cx: number; cy: number } {
  const m = /<p:sldSz\b[^>]*\bcx="(\d+)"[^>]*\bcy="(\d+)"/.exec(zip.file("ppt/presentation.xml")?.asText() ?? "");
  return m ? { cx: Number(m[1]), cy: Number(m[2]) } : { cx: 7_556_500, cy: 10_699_750 };
}

function maxShapeId(slide: string): number {
  return Math.max(1, ...[...slide.matchAll(/<p:cNvPr\b[^>]*\sid="(\d+)"/g)].map((m) => Number(m[1])));
}

function graphicFrame(o: { id: number; name: string; descr: string; relId: string; x: number; y: number; cx: number; cy: number }): string {
  return (
    `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${o.id}" name="${xmlEscape(o.name)}" descr="${xmlEscape(o.descr)}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>` +
    `<p:xfrm><a:off x="${o.x}" y="${o.y}"/><a:ext cx="${o.cx}" cy="${o.cy}"/></p:xfrm>` +
    `<a:graphic><a:graphicData uri="${NS_C}"><c:chart xmlns:c="${NS_C}" xmlns:r="${NS_R}" r:id="${o.relId}"/></a:graphicData></a:graphic></p:graphicFrame>`
  );
}

/** Inserts the charts of the slides; returns the number of chart frames placed. */
export function embedChartsPptx(zip: PizZip, specs: readonly ChartSpec[]): number {
  const slides = slideOrder(zip);
  // Markers outside the slides (notes, layouts, masters) cannot carry a chart: they are removed.
  for (const name of Object.keys(zip.files)) {
    if (!/^ppt\/.*\.xml$/.test(name) || slides.includes(name)) continue;
    const xml = zip.file(name)?.asText();
    if (xml && new RegExp(CHART_MARKER_RE.source).test(xml)) zip.file(name, xml.replace(CHART_MARKER_RE, ""));
  }
  const size = slideSize(zip);
  let chartNo = nextFree(zip, /^ppt\/charts\/chart(\d+)\.xml$/);
  let types = zip.file(TYPES)?.asText() ?? "";
  types = addDefault(types, "xlsx", CT_XLSX);
  let placed = 0;

  for (const slideName of slides) {
    let slide = zip.file(slideName)!.asText();
    if (!new RegExp(CHART_MARKER_RE.source).test(slide)) continue;
    const relsName = slideName.replace(/^ppt\/slides\/(slide\d+\.xml)$/, "ppt/slides/_rels/$1.rels");
    let rels = zip.file(relsName)?.asText() ?? `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${NS_PKG_REL}"></Relationships>`;
    let shapeId = maxShapeId(slide) + 1;

    slide = slide.replace(/<p:sp\b[^>]*>[\s\S]*?<\/p:sp>/g, (shape) => {
      const m = new RegExp(CHART_MARKER_RE.source).exec(shape);
      if (!m) return shape;
      const spec = specs[Number(m[1])];
      if (!spec) return shape.replace(CHART_MARKER_RE, "");
      // Position and size of the shape; a shape without its own transform (inherited placeholder) gets a centred frame.
      const xf = /<a:xfrm\b[^>]*>\s*<a:off x="(-?\d+)" y="(-?\d+)"\/>\s*<a:ext cx="(\d+)" cy="(\d+)"\/>/.exec(shape);
      const box = xf
        ? { x: Number(xf[1]), y: Number(xf[2]), cx: Number(xf[3]), cy: Number(xf[4]) }
        : { x: Math.round(size.cx * 0.1), y: Math.round(size.cy * 0.3), cx: Math.round(size.cx * 0.8), cy: Math.round(size.cy * 0.4) };
      const n = chartNo++;
      const relId = `rIdMdpChart${n}`;
      const workbook = `mdp-chart-${n}.xlsx`;
      zip.file(`ppt/charts/chart${n}.xml`, chartSpaceXml(spec, { externalRelId: "rId1", transparent: true }));
      zip.file(`ppt/charts/_rels/chart${n}.xml.rels`, chartRelsXml(`../embeddings/${workbook}`));
      zip.file(`ppt/embeddings/${workbook}`, chartWorkbook(spec), { binary: true });
      rels = rels.replace(/<\/Relationships>\s*$/, `<Relationship Id="${relId}" Type="${REL_CHART}" Target="../charts/chart${n}.xml"/></Relationships>`);
      types = addOverride(types, `/ppt/charts/chart${n}.xml`, CT_CHART);
      placed++;
      return graphicFrame({ id: shapeId++, name: `Chart ${n}`, descr: spec.alt, relId, ...box });
    });
    // Markers left in table cells or other frames: no chart can live there.
    slide = slide.replace(CHART_MARKER_RE, "");
    zip.file(slideName, ensureSlideNamespaces(slide));
    zip.file(relsName, rels);
  }
  if (types) zip.file(TYPES, types);
  return placed;
}

/** Adds the draft stamp (top left, small, red on a light box) to every slide. Returns the number of slides stamped. */
export function stampDraftPptx(zip: PizZip, text: string, lang: string): number {
  const size = slideSize(zip);
  const cx = Math.round(size.cx * 0.6);
  const cy = Math.round(size.cy * 0.03);
  let stamped = 0;
  for (const slideName of slideOrder(zip)) {
    let slide = zip.file(slideName)!.asText();
    const id = maxShapeId(slide) + 1;
    const box =
      `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="MDP draft stamp"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>` +
      `<p:spPr><a:xfrm><a:off x="${Math.round(size.cx * 0.02)}" y="${Math.round(size.cy * 0.005)}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>` +
      `<a:solidFill><a:srgbClr val="FFF4CE"/></a:solidFill><a:ln w="6350"><a:solidFill><a:srgbClr val="C00000"/></a:solidFill></a:ln></p:spPr>` +
      `<p:txBody><a:bodyPr wrap="square" lIns="36000" tIns="18000" rIns="36000" bIns="18000" anchor="ctr"><a:normAutofit/></a:bodyPr><a:lstStyle/>` +
      `<a:p><a:pPr algn="l"/><a:r><a:rPr lang="${lang}" sz="800" b="1"><a:solidFill><a:srgbClr val="C00000"/></a:solidFill></a:rPr><a:t>${xmlEscape(text)}</a:t></a:r></a:p></p:txBody></p:sp>`;
    slide = slide.replace(/<\/p:spTree>/, `${box}</p:spTree>`);
    zip.file(slideName, ensureSlideNamespaces(slide));
    stamped++;
  }
  return stamped;
}

/**
 * Replaces the figure and table markers of the given parts (in reading order) by consecutive numbers: the first
 * `{fig}` of the file becomes 1, the next 2, and so on; tables are numbered on their own.
 */
export function numberFiguresAndTables(zip: PizZip, parts: readonly string[]): { figures: number; tables: number } {
  let fig = 0;
  let tab = 0;
  for (const name of parts) {
    const file = zip.file(name);
    if (!file) continue;
    let xml = file.asText();
    if (!xml.includes(FIG_MARKER) && !xml.includes(TAB_MARKER)) continue;
    xml = xml.split(FIG_MARKER).reduce((acc, piece, i) => (i === 0 ? piece : `${acc}${++fig}${piece}`), "");
    xml = xml.split(TAB_MARKER).reduce((acc, piece, i) => (i === 0 ? piece : `${acc}${++tab}${piece}`), "");
    zip.file(name, xml);
  }
  return { figures: fig, tables: tab };
}
