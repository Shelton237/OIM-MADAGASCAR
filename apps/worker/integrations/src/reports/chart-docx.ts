import type PizZip from "pizzip";
import { CHART_MARKER_RE, type ChartSpec } from "./charts";
import {
  chartExtent,
  chartRelsXml,
  chartSpaceXml,
  chartWorkbook,
  CT_CHART,
  CT_XLSX,
  inlineChartDrawing,
  NS_PKG_REL,
  NS_R,
  NS_WP,
  REL_CHART,
} from "./chart-xml";

/**
 * Places the charts of a generation in a rendered DOCX package. The chart tags were filled with markers
 * (`__MDP_CHART_n__`); each marker of the document body becomes an inline drawing in its run, with its chart part,
 * relationships, embedded workbook and content types. A marker left in another part (header, footer) is removed:
 * charts are only supported in the body. Only adds parts, so the template's own content is untouched.
 */

const DOC = "word/document.xml";
const DOC_RELS = "word/_rels/document.xml.rels";
const TYPES = "[Content_Types].xml";

function nextFree(zip: PizZip, pattern: RegExp): number {
  let max = 0;
  for (const name of Object.keys(zip.files)) {
    const m = pattern.exec(name);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max + 1;
}

function ensureRootNamespaces(xml: string): string {
  return xml.replace(/<w:document\b[^>]*>/, (tag) => {
    let out = tag;
    if (!/\sxmlns:wp=/.test(out)) out = out.replace(/>$/, ` xmlns:wp="${NS_WP}">`);
    if (!/\sxmlns:r=/.test(out)) out = out.replace(/>$/, ` xmlns:r="${NS_R}">`);
    return out;
  });
}

function addOverride(types: string, partName: string, contentType: string): string {
  if (types.includes(`PartName="${partName}"`)) return types;
  return types.replace(/<\/Types>\s*$/, `<Override PartName="${partName}" ContentType="${contentType}"/></Types>`);
}

function addDefault(types: string, extension: string, contentType: string): string {
  if (new RegExp(`Extension="${extension}"`, "i").test(types)) return types;
  return types.replace(/(<Types\b[^>]*>)/, `$1<Default Extension="${extension}" ContentType="${contentType}"/>`);
}

/** Inserts the charts; returns the number of drawings placed in the body. */
export function embedCharts(zip: PizZip, specs: readonly ChartSpec[]): number {
  // Markers outside the body cannot carry a drawing here: they are removed.
  for (const name of Object.keys(zip.files)) {
    if (name === DOC || !/^word\/[^/]+\.xml$/.test(name)) continue;
    const xml = zip.file(name)?.asText();
    if (xml && CHART_MARKER_RE.test(xml)) zip.file(name, xml.replace(CHART_MARKER_RE, ""));
    CHART_MARKER_RE.lastIndex = 0;
  }
  const docFile = zip.file(DOC);
  if (!docFile) return 0;
  let doc = docFile.asText();
  if (!new RegExp(CHART_MARKER_RE.source).test(doc)) return 0;

  let chartNo = nextFree(zip, /^word\/charts\/chart(\d+)\.xml$/);
  let docPrId = Math.max(0, ...[...doc.matchAll(/<wp:docPr\b[^>]*\sid="(\d+)"/g)].map((m) => Number(m[1]))) + 1;
  let rels = zip.file(DOC_RELS)?.asText() ?? `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${NS_PKG_REL}"></Relationships>`;
  let types = zip.file(TYPES)?.asText() ?? "";
  types = addDefault(types, "xlsx", CT_XLSX);
  let placed = 0;

  doc = doc.replace(CHART_MARKER_RE, (_m, idx: string) => {
    const spec = specs[Number(idx)];
    if (!spec) return "";
    const n = chartNo++;
    const relId = `rIdMdpChart${n}`;
    const workbook = `mdp-chart-${n}.xlsx`;
    zip.file(`word/charts/chart${n}.xml`, chartSpaceXml(spec, "rId1"));
    zip.file(`word/charts/_rels/chart${n}.xml.rels`, chartRelsXml(`../embeddings/${workbook}`));
    zip.file(`word/embeddings/${workbook}`, chartWorkbook(spec), { binary: true });
    rels = rels.replace(/<\/Relationships>\s*$/, `<Relationship Id="${relId}" Type="${REL_CHART}" Target="charts/chart${n}.xml"/></Relationships>`);
    types = addOverride(types, `/word/charts/chart${n}.xml`, CT_CHART);
    const { cx, cy } = chartExtent(spec);
    placed++;
    // The marker sits in a w:t of a run: close the text, put the drawing in the same run, reopen the text.
    return `</w:t>${inlineChartDrawing({ relId, docPrId: docPrId++, name: `Chart ${n}`, descr: spec.alt, cx, cy })}<w:t xml:space="preserve">`;
  });
  // Empty text elements left around a drawing are harmless; drop the obvious ones to keep the XML tidy.
  doc = doc.replace(/<w:t xml:space="preserve"><\/w:t>/g, "").replace(/<w:t(?:\s[^>]*)?><\/w:t>/g, "");
  zip.file(DOC, ensureRootNamespaces(doc));
  zip.file(DOC_RELS, rels);
  if (types) zip.file(TYPES, types);
  return placed;
}
