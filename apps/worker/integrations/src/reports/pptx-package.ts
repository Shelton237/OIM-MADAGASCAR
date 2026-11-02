import PizZip from "pizzip";
import { NS_A, NS_PKG_REL, NS_R, xmlEscape } from "./chart-xml";
import { OFFICE_LANG, toReportLocale, type ReportLocale } from "./i18n";
import { FIXED_ZIP_DATE, normalizeZip } from "./zip";

/**
 * Minimal, valid PresentationML packages written from scratch (ECMA-376 part 1, §19): one blank layout, one master,
 * one theme and any number of slides made of text boxes and tables. Used for the sample template of the catalogue
 * (a .pptx holding every field, without any logo or third-party asset) and by the tests, which build small synthetic
 * templates with it. Deterministic: fixed dates, canonical archive.
 */

export const NS_P = "http://schemas.openxmlformats.org/presentationml/2006/main";
export const CT_SLIDE = "application/vnd.openxmlformats-officedocument.presentationml.slide+xml";
export const CT_PRESENTATION = "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml";
const CT_LAYOUT = "application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml";
const CT_MASTER = "application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml";
const CT_THEME = "application/vnd.openxmlformats-officedocument.theme+xml";
const REL_OFFICE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/** A4 portrait, the page of the mission's dashboards (EMU). */
export const SLIDE_A4_PORTRAIT = { cx: 7_556_500, cy: 10_699_750 } as const;
/** 16:9 landscape (EMU). */
export const SLIDE_16_9 = { cx: 12_192_000, cy: 6_858_000 } as const;

const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

export interface PptxRun {
  text: string;
  bold?: boolean;
  /** Font size in hundredths of a point (1200 = 12 pt). */
  size?: number;
  /** RRGGBB. */
  color?: string;
  mono?: boolean;
}
export type PptxParagraph = string | PptxRun[];

export interface PptxBox {
  x: number;
  y: number;
  cx: number;
  cy: number;
}

interface ShapeOpts extends PptxBox {
  id: number;
  name: string;
  /** Default font size of the runs (hundredths of a point). */
  size?: number;
  /** Fill colour of the box (RRGGBB), none by default. */
  fill?: string;
  anchor?: "t" | "ctr" | "b";
}

function runXml(r: PptxRun, lang: string, size: number): string {
  const attrs = `lang="${lang}" sz="${r.size ?? size}"${r.bold ? ' b="1"' : ""} dirty="0"`;
  const fill = r.color ? `<a:solidFill><a:srgbClr val="${r.color}"/></a:solidFill>` : "";
  const font = r.mono ? '<a:latin typeface="Consolas"/>' : "";
  return `<a:r><a:rPr ${attrs}>${fill}${font}</a:rPr><a:t>${xmlEscape(r.text)}</a:t></a:r>`;
}

function paragraphXml(p: PptxParagraph, lang: string, size: number): string {
  const runs = typeof p === "string" ? [{ text: p }] : p;
  return `<a:p>${runs.map((r) => runXml(r, lang, size)).join("")}<a:endParaRPr lang="${lang}" sz="${size}" dirty="0"/></a:p>`;
}

const xfrm = (b: PptxBox) => `<a:xfrm><a:off x="${b.x}" y="${b.y}"/><a:ext cx="${b.cx}" cy="${b.cy}"/></a:xfrm>`;

/** A text box (`p:sp`). Each paragraph may hold several runs: a tag split over runs is a legitimate test case. */
export function pptxTextBox(o: ShapeOpts & { paragraphs: PptxParagraph[]; locale?: ReportLocale }): string {
  const lang = OFFICE_LANG[toReportLocale(o.locale)];
  const size = o.size ?? 1100;
  const fill = o.fill ? `<a:solidFill><a:srgbClr val="${o.fill}"/></a:solidFill>` : "<a:noFill/>";
  return (
    `<p:sp><p:nvSpPr><p:cNvPr id="${o.id}" name="${xmlEscape(o.name)}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>` +
    `<p:spPr>${xfrm(o)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${fill}</p:spPr>` +
    `<p:txBody><a:bodyPr wrap="square" rtlCol="0" anchor="${o.anchor ?? "t"}"><a:normAutofit/></a:bodyPr><a:lstStyle/>${o.paragraphs.map((p) => paragraphXml(p, lang, size)).join("")}</p:txBody></p:sp>`
  );
}

/**
 * A table (`p:graphicFrame` holding `a:tbl`): `rows[0]` is the header. Cell texts are written as single runs; a
 * `{#loop}` opened in a cell and closed in another cell of the same row repeats that row (docxtemplater).
 */
export function pptxTable(o: ShapeOpts & { rows: string[][]; headerFill?: string; locale?: ReportLocale }): string {
  const lang = OFFICE_LANG[toReportLocale(o.locale)];
  const size = o.size ?? 900;
  const cols = Math.max(1, ...o.rows.map((r) => r.length));
  const colW = Math.floor(o.cx / cols);
  const rowH = Math.floor(o.cy / Math.max(1, o.rows.length));
  const grid = Array.from({ length: cols }, () => `<a:gridCol w="${colW}"/>`).join("");
  const tr = (cells: string[], header: boolean) =>
    `<a:tr h="${rowH}">${Array.from({ length: cols }, (_, i) => {
      const text = cells[i] ?? "";
      const fill = header && o.headerFill ? `<a:solidFill><a:srgbClr val="${o.headerFill}"/></a:solidFill>` : "";
      return `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/>${paragraphXml(header ? [{ text, bold: true, color: o.headerFill ? "FFFFFF" : undefined }] : text, lang, size)}</a:txBody><a:tcPr>${fill}</a:tcPr></a:tc>`;
    }).join("")}</a:tr>`;
  return (
    `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${o.id}" name="${xmlEscape(o.name)}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>` +
    `<p:xfrm><a:off x="${o.x}" y="${o.y}"/><a:ext cx="${o.cx}" cy="${o.cy}"/></p:xfrm>` +
    `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1" bandRow="1"/><a:tblGrid>${grid}</a:tblGrid>` +
    `${o.rows.map((r, i) => tr(r, i === 0)).join("")}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`
  );
}

export interface PptxPackageOptions {
  locale: ReportLocale;
  size?: { cx: number; cy: number };
  /** Title of the document (docProps/core.xml). */
  title?: string;
}

const SP_TREE_HEAD =
  '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';

function slideXml(shapes: string[]): string {
  return `${XML_DECL}<p:sld xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"><p:cSld><p:spTree>${SP_TREE_HEAD}${shapes.join("")}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
}

function themeXml(): string {
  const font = (typeface: string) => `<a:latin typeface="${typeface}"/><a:ea typeface=""/><a:cs typeface=""/>`;
  const fillStyles = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'.repeat(3);
  const lnStyles = '<a:ln w="9525" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>'.repeat(3);
  const effectStyles = "<a:effectStyle><a:effectLst/></a:effectStyle>".repeat(3);
  return (
    `${XML_DECL}<a:theme xmlns:a="${NS_A}" name="MDP"><a:themeElements><a:clrScheme name="MDP">` +
    '<a:dk1><a:srgbClr val="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="404040"/></a:dk2><a:lt2><a:srgbClr val="F2F2F2"/></a:lt2>' +
    '<a:accent1><a:srgbClr val="0033A0"/></a:accent1><a:accent2><a:srgbClr val="418FDE"/></a:accent2><a:accent3><a:srgbClr val="00A3AD"/></a:accent3>' +
    '<a:accent4><a:srgbClr val="F2A900"/></a:accent4><a:accent5><a:srgbClr val="D22630"/></a:accent5><a:accent6><a:srgbClr val="5C2D91"/></a:accent6>' +
    '<a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink></a:clrScheme>' +
    `<a:fontScheme name="MDP"><a:majorFont>${font("Arial")}</a:majorFont><a:minorFont>${font("Arial")}</a:minorFont></a:fontScheme>` +
    `<a:fmtScheme name="MDP"><a:fillStyleLst>${fillStyles}</a:fillStyleLst><a:lnStyleLst>${lnStyles}</a:lnStyleLst><a:effectStyleLst>${effectStyles}</a:effectStyleLst><a:bgFillStyleLst>${fillStyles}</a:bgFillStyleLst></a:fmtScheme>` +
    "</a:themeElements></a:theme>"
  );
}

function masterXml(): string {
  return (
    `${XML_DECL}<p:sldMaster xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>${SP_TREE_HEAD}</p:spTree></p:cSld>` +
    '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>' +
    '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle><a:lvl1pPr/></p:titleStyle><p:bodyStyle><a:lvl1pPr/></p:bodyStyle><p:otherStyle><a:lvl1pPr/></p:otherStyle></p:txStyles></p:sldMaster>'
  );
}

function layoutXml(): string {
  return `${XML_DECL}<p:sldLayout xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}" type="blank" preserve="1"><p:cSld name="Blank"><p:spTree>${SP_TREE_HEAD}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;
}

const rels = (items: { id: string; type: string; target: string }[]) =>
  `${XML_DECL}<Relationships xmlns="${NS_PKG_REL}">${items.map((r) => `<Relationship Id="${r.id}" Type="${r.type}" Target="${xmlEscape(r.target)}"/>`).join("")}</Relationships>`;

/** Every part of the package, by name. `slides[i]` is the list of shape XML fragments of slide i + 1. */
export function pptxParts(slides: string[][], opts: PptxPackageOptions): Record<string, string> {
  const size = opts.size ?? SLIDE_A4_PORTRAIT;
  const fixed = FIXED_ZIP_DATE.toISOString().replace(/\.\d{3}Z$/, "Z");
  const parts: Record<string, string> = {};
  const overrides: string[] = [
    `<Override PartName="/ppt/presentation.xml" ContentType="${CT_PRESENTATION}"/>`,
    `<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="${CT_MASTER}"/>`,
    `<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="${CT_LAYOUT}"/>`,
    `<Override PartName="/ppt/theme/theme1.xml" ContentType="${CT_THEME}"/>`,
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>',
    '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>',
  ];
  const presRels = [
    { id: "rId1", type: `${REL_OFFICE}/slideMaster`, target: "slideMasters/slideMaster1.xml" },
    { id: "rId2", type: `${REL_OFFICE}/theme`, target: "theme/theme1.xml" },
  ];
  const sldIds: string[] = [];
  slides.forEach((shapes, i) => {
    const n = i + 1;
    parts[`ppt/slides/slide${n}.xml`] = slideXml(shapes);
    parts[`ppt/slides/_rels/slide${n}.xml.rels`] = rels([{ id: "rId1", type: `${REL_OFFICE}/slideLayout`, target: "../slideLayouts/slideLayout1.xml" }]);
    overrides.push(`<Override PartName="/ppt/slides/slide${n}.xml" ContentType="${CT_SLIDE}"/>`);
    presRels.push({ id: `rId${n + 2}`, type: `${REL_OFFICE}/slide`, target: `slides/slide${n}.xml` });
    sldIds.push(`<p:sldId id="${255 + n}" r:id="rId${n + 2}"/>`);
  });
  parts["[Content_Types].xml"] =
    `${XML_DECL}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${overrides.join("")}</Types>`;
  parts["_rels/.rels"] = rels([
    { id: "rId1", type: `${REL_OFFICE}/officeDocument`, target: "ppt/presentation.xml" },
    { id: "rId2", type: "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties", target: "docProps/core.xml" },
    { id: "rId3", type: `${REL_OFFICE}/extended-properties`, target: "docProps/app.xml" },
  ]);
  parts["ppt/presentation.xml"] =
    `${XML_DECL}<p:presentation xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}" saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>` +
    `<p:sldIdLst>${sldIds.join("")}</p:sldIdLst><p:sldSz cx="${size.cx}" cy="${size.cy}"/><p:notesSz cx="6858000" cy="9144000"/><p:defaultTextStyle><a:defPPr><a:defRPr lang="${OFFICE_LANG[toReportLocale(opts.locale)]}"/></a:defPPr></p:defaultTextStyle></p:presentation>`;
  parts["ppt/_rels/presentation.xml.rels"] = rels(presRels);
  parts["ppt/slideMasters/slideMaster1.xml"] = masterXml();
  parts["ppt/slideMasters/_rels/slideMaster1.xml.rels"] = rels([
    { id: "rId1", type: `${REL_OFFICE}/slideLayout`, target: "../slideLayouts/slideLayout1.xml" },
    { id: "rId2", type: `${REL_OFFICE}/theme`, target: "../theme/theme1.xml" },
  ]);
  parts["ppt/slideLayouts/slideLayout1.xml"] = layoutXml();
  parts["ppt/slideLayouts/_rels/slideLayout1.xml.rels"] = rels([{ id: "rId1", type: `${REL_OFFICE}/slideMaster`, target: "../slideMasters/slideMaster1.xml" }]);
  parts["ppt/theme/theme1.xml"] = themeXml();
  parts["docProps/core.xml"] =
    `${XML_DECL}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">` +
    `<dc:title>${xmlEscape(opts.title ?? "")}</dc:title><dc:creator></dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${fixed}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${fixed}</dcterms:modified></cp:coreProperties>`;
  parts["docProps/app.xml"] =
    `${XML_DECL}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>MDP</Application><Slides>${slides.length}</Slides></Properties>`;
  return parts;
}

/** The package as a canonical .pptx. */
export function pptxPackage(slides: string[][], opts: PptxPackageOptions): Buffer {
  const zip = new PizZip();
  for (const [name, xml] of Object.entries(pptxParts(slides, opts))) zip.file(name, xml, { date: FIXED_ZIP_DATE, createFolders: false });
  return normalizeZip(zip.generate({ type: "nodebuffer", compression: "DEFLATE" }));
}
