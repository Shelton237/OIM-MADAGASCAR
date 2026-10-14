/**
 * Builds the demonstration report templates (DOCX and XLSX) deposited by `db:seed-demo`.
 *
 *   pnpm db:demo-templates        (from the repository root; rewrites packages/db/scripts/demo/templates/)
 *
 * Output is reproducible: the same script always yields the same bytes (canonical archive, fixed dates).
 * Named fields follow the grammar of src/reports/template.ts (docxtemplater core and exceljs, no paid module).
 * Text only, no logo. The data in the generated reports is the fictional demonstration data set.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ExcelJS from "exceljs";
import PizZip from "pizzip";
import { FIXED_ZIP_DATE, normalizeZip } from "../src/reports/zip";

const OUT_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "packages", "db", "scripts", "demo", "templates");

export const DEMO_TEMPLATE_FILES = {
  docx: "rapport-surveillance-mpox-demo.docx",
  xlsx: "rapport-surveillance-mpox-demo.xlsx",
} as const;

const BLUE = "0033A0";
const GREY = "595959";
const FONT = "Arial";
const TITLE = "Rapport de surveillance - Mpox, points d'entrée";
const BANNER = "Données de démonstration, fictives";

// ------------------------------------------------------------------------------------------------ DOCX

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

interface RunOpts {
  bold?: boolean;
  italic?: boolean;
  color?: string;
  size?: number; // half-points
}

/** A single run: a placeholder never spans several runs, which docxtemplater needs. */
const run = (text: string, o: RunOpts = {}) =>
  `<w:r><w:rPr>${o.bold ? "<w:b/>" : ""}${o.italic ? "<w:i/>" : ""}${o.color ? `<w:color w:val="${o.color}"/>` : ""}${o.size ? `<w:sz w:val="${o.size}"/><w:szCs w:val="${o.size}"/>` : ""}</w:rPr><w:t xml:space="preserve">${esc(text)}</w:t></w:r>`;

interface ParaOpts extends RunOpts {
  style?: string;
  align?: "left" | "right" | "center";
  shade?: string;
  keepNext?: boolean;
  before?: number;
  after?: number;
}

const para = (text: string, o: ParaOpts = {}) =>
  `<w:p><w:pPr>${o.style ? `<w:pStyle w:val="${o.style}"/>` : ""}${o.keepNext ? "<w:keepNext/>" : ""}${o.shade ? `<w:shd w:val="clear" w:color="auto" w:fill="${o.shade}"/>` : ""}<w:spacing w:before="${o.before ?? 0}" w:after="${o.after ?? 120}"/>${o.align ? `<w:jc w:val="${o.align}"/>` : ""}</w:pPr>${text ? run(text, o) : ""}</w:p>`;

const CONTENT_WIDTH = 9638; // A4 minus 2 cm margins, in twips

function cell(text: string, width: number, o: ParaOpts & { fill?: string; align?: "left" | "right" | "center" } = {}) {
  return `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${o.fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${o.fill}"/>` : ""}<w:vAlign w:val="center"/></w:tcPr>${para(text, { ...o, after: 40, before: 40 })}</w:tc>`;
}

/** Table with a blue header row. `body` rows are arrays of cell texts (placeholders included). */
function table(widths: number[], header: string[], body: string[][], alignRight: number[] = []) {
  const grid = widths.map((w) => `<w:gridCol w:w="${w}"/>`).join("");
  const border = (n: string) => `<w:${n} w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>`;
  const head = `<w:tr><w:trPr><w:cantSplit/><w:tblHeader/></w:trPr>${header
    .map((h, i) => cell(h, widths[i] as number, { bold: true, color: "FFFFFF", fill: BLUE, align: alignRight.includes(i) ? "right" : "left" }))
    .join("")}</w:tr>`;
  const rows = body
    .map(
      (r, n) =>
        `<w:tr><w:trPr><w:cantSplit/></w:trPr>${r.map((t, i) => cell(t, widths[i] as number, { fill: n % 2 ? "F2F5FB" : undefined, align: alignRight.includes(i) ? "right" : "left" })).join("")}</w:tr>`,
    )
    .join("");
  return `<w:tbl><w:tblPr><w:tblW w:w="${CONTENT_WIDTH}" w:type="dxa"/><w:tblBorders>${["top", "left", "bottom", "right", "insideH", "insideV"].map(border).join("")}</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${grid}</w:tblGrid>${head}${rows}</w:tbl>${para("", { after: 120 })}`;
}

const h2 = (t: string) => para(t, { style: "Heading2", keepNext: true });

/** Row of the key figures table: label, value and unit of one indicator. */
const keyRow = (code: string) => [`{ind.${code}.label}`, `{ind.${code}}`, `{ind.${code}.unit}`];

function documentXml(): string {
  const body: string[] = [];
  body.push(para("OIM Madagascar - Plateforme de données de mobilité", { color: BLUE, bold: true, size: 18, after: 60 }));
  body.push(para(BANNER, { bold: true, align: "center", shade: "FFF2CC", color: "7F6000", size: 22, before: 60, after: 120 }));
  body.push(para("{data.notice}", { italic: true, color: "C00000", size: 18 }));
  body.push(para(TITLE, { style: "Title" }));
  body.push(para("{project.name}", { bold: true, size: 24, after: 60 }));
  body.push(para("Période : {period.label} (du {period.start} au {period.end})", { size: 20, after: 40 }));
  body.push(para("Version {report.version}. Données arrêtées au {data.as_of}. États inclus : {data.states}.", { color: GREY, size: 18 }));

  // Narrative of the project layout: the ten sections of the Reports screen (text, figures as native charts with their
  // caption and one line per series or bar).
  body.push(para("{#report_sections}"));
  body.push(para("{section_no}. {section_title}", { style: "Heading2", keepNext: true }));
  body.push(para("{#paragraphs}"));
  body.push(para("{para}"));
  body.push(para("{/paragraphs}"));
  body.push(para("{#figures}"));
  body.push(para("{figure_caption}", { bold: true, color: BLUE, size: 16, keepNext: true, after: 40 }));
  body.push(para("{figure_chart}"));
  body.push(para("{#figure_lines}"));
  body.push(para("{line_label} : {line_value}", { size: 18, after: 20 }));
  body.push(para("{/figure_lines}"));
  body.push(para("{/figures}"));
  body.push(para("{/report_sections}"));

  body.push(h2("Annexe 1. Chiffres clés"));
  body.push(
    table(
      [4638, 2500, 2500],
      ["Indicateur", "Valeur", "Unité"],
      ["observed", "interviews", "entries", "exits", "active_points"].map(keyRow),
      [1],
    ),
  );

  body.push(h2("Annexe 2. Flux par point de suivi"));
  body.push(
    table(
      [3238, 2133, 2133, 2134],
      ["Point de suivi", "Voyageurs observés", "Entrées", "Sorties"],
      [["{#site_table}{geo_name}", "{ind.observed}", "{ind.entries}", "{ind.exits}{/site_table}"]],
      [1, 2, 3],
    ),
  );

  body.push(h2("Annexe 3. Régions d'origine des entrées"));
  body.push(
    table(
      [4638, 2500, 2500],
      ["Région d'origine", "Entrées", "Part"],
      [["{#by_cat.origin_regions}{geo_name}", "{value}", "{share}{/by_cat.origin_regions}"]],
      [1, 2],
    ),
  );
  body.push(para("{chart.bar.origin_regions}"));

  body.push(h2("Annexe 4. Direction des flux et moyens de transport"));
  body.push(
    table(
      [4638, 2500, 2500],
      ["Direction", "Voyageurs", "Part"],
      [["{#by_cat.flow_direction}{geo_name}", "{value}", "{share}{/by_cat.flow_direction}"]],
      [1, 2],
    ),
  );
  body.push(
    table(
      [4638, 2500, 2500],
      ["Moyen de transport", "Entretiens", "Part"],
      [["{#by_cat.transport_modes}{geo_name}", "{value}", "{share}{/by_cat.transport_modes}"]],
      [1, 2],
    ),
  );
  body.push(para("{chart.pie.transport_modes}"));

  body.push(h2("Annexe 5. Qualité des données"));
  body.push(
    table(
      [4638, 2500, 2500],
      ["Indicateur", "Valeur", "Unité"],
      ["completeness", "timeliness", "duplicates", "unresolved_locations"].map(keyRow),
      [1],
    ),
  );

  body.push(h2("Annexe 6. Analyse (à rédiger)"));
  body.push(
    `<w:tbl><w:tblPr><w:tblW w:w="${CONTENT_WIDTH}" w:type="dxa"/><w:tblBorders>${["top", "left", "bottom", "right"]
      .map((n) => `<w:${n} w:val="dashed" w:sz="8" w:space="0" w:color="${BLUE}"/>`)
      .join("")}</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="120" w:type="dxa"/><w:left w:w="160" w:type="dxa"/><w:bottom w:w="120" w:type="dxa"/><w:right w:w="160" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="${CONTENT_WIDTH}"/></w:tblGrid><w:tr><w:trPr><w:trHeight w:val="3400" w:hRule="atLeast"/></w:trPr><w:tc><w:tcPr><w:tcW w:w="${CONTENT_WIDTH}" w:type="dxa"/></w:tcPr>${para(
      "Zone réservée à l'analyste : interprétation des chiffres ci-dessus, points d'attention, recommandations. Ce texte est rédigé par une personne ; la plateforme ne l'écrit pas.",
      { italic: true, color: GREY, size: 18 },
    )}${para("")}${para("")}${para("")}</w:tc></w:tr></w:tbl>`,
  );
  body.push(para("", { after: 120 }));
  body.push(
    para("Document produit par la plateforme à partir des agrégats du projet ; le remplissage est déterministe et aucun texte n'est généré par un modèle de langage. Les chiffres proviennent du jeu de démonstration, entièrement fictif.", {
      italic: true,
      color: GREY,
      size: 16,
    }),
  );

  const sect =
    '<w:sectPr><w:footerReference w:type="default" r:id="rId2"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr>';
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body.join("")}${sect}</w:body></w:document>`;
}

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${FONT}" w:hAnsi="${FONT}" w:eastAsia="${FONT}" w:cs="${FONT}"/><w:sz w:val="20"/><w:szCs w:val="20"/><w:lang w:val="fr-FR"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style><w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="12" w:space="4" w:color="${BLUE}"/></w:pBdr><w:spacing w:before="240" w:after="200"/></w:pPr><w:rPr><w:b/><w:color w:val="${BLUE}"/><w:sz w:val="44"/><w:szCs w:val="44"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="320" w:after="120"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:color w:val="${BLUE}"/><w:sz w:val="26"/><w:szCs w:val="26"/></w:rPr></w:style></w:styles>`;

const FOOTER = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:color w:val="${GREY}"/><w:sz w:val="16"/></w:rPr><w:t xml:space="preserve">${esc(BANNER)} - Page </w:t></w:r><w:r><w:rPr><w:color w:val="${GREY}"/><w:sz w:val="16"/></w:rPr><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:rPr><w:color w:val="${GREY}"/><w:sz w:val="16"/></w:rPr><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:rPr><w:color w:val="${GREY}"/><w:sz w:val="16"/></w:rPr><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:rPr><w:color w:val="${GREY}"/><w:sz w:val="16"/></w:rPr><w:t>1</w:t></w:r><w:r><w:rPr><w:color w:val="${GREY}"/><w:sz w:val="16"/></w:rPr><w:fldChar w:fldCharType="end"/></w:r></w:p></w:ftr>`;

export function buildDocx(): Buffer {
  const zip = new PizZip();
  const add = (name: string, xml: string) => zip.file(name, xml, { date: FIXED_ZIP_DATE });
  add(
    "[Content_Types].xml",
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>',
  );
  add(
    "_rels/.rels",
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>',
  );
  add(
    "word/_rels/document.xml.rels",
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/></Relationships>',
  );
  add("word/document.xml", documentXml());
  add("word/styles.xml", STYLES);
  add("word/footer1.xml", FOOTER);
  add(
    "docProps/core.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${esc(TITLE)}</dc:title><dc:creator>MDP</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">2000-01-01T00:00:00Z</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">2000-01-01T00:00:00Z</dcterms:modified></cp:coreProperties>`,
  );
  return normalizeZip(zip.generate({ type: "nodebuffer", compression: "DEFLATE" }));
}

// ------------------------------------------------------------------------------------------------ XLSX

const head = (ws: ExcelJS.Worksheet, row: number, cols: number) => {
  for (let c = 1; c <= cols; c++) {
    const cellRef = ws.getRow(row).getCell(c);
    cellRef.font = { name: FONT, bold: true, color: { argb: "FFFFFFFF" } };
    cellRef.fill = { type: "pattern", pattern: "solid", fgColor: { argb: `FF${BLUE}` } };
    cellRef.alignment = { vertical: "middle", horizontal: c === 1 ? "left" : "right", wrapText: true };
  }
};

function frame(ws: ExcelJS.Worksheet, title: string, cols: number): void {
  ws.getCell("A1").value = title;
  ws.getCell("A1").font = { name: FONT, bold: true, size: 14, color: { argb: `FF${BLUE}` } };
  ws.getCell("A2").value = "{report.title}";
  ws.getCell("A2").font = { name: FONT, bold: true };
  ws.getCell("A3").value = "Période : {period.label} ({period.start} au {period.end}). Données arrêtées au {data.as_of}.";
  ws.getCell("A3").font = { name: FONT, color: { argb: `FF${GREY}` } };
  ws.getCell("A4").value = BANNER;
  ws.getCell("A4").font = { name: FONT, bold: true, color: { argb: "FF7F6000" } };
  ws.mergeCells(4, 1, 4, cols);
  ws.getCell("A4").fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFF2CC" } };
  ws.getCell("A5").value = "{data.notice}";
  ws.getCell("A5").font = { name: FONT, italic: true, color: { argb: "FFC00000" } };
}

function body(ws: ExcelJS.Worksheet, rowNo: number, values: (string | number)[], formats: (string | undefined)[]): void {
  const row = ws.getRow(rowNo);
  values.forEach((v, i) => {
    const c = row.getCell(i + 1);
    c.value = v;
    c.font = { name: FONT };
    c.alignment = { horizontal: i === 0 ? "left" : "right" };
    if (formats[i]) c.numFmt = formats[i] as string;
  });
}

export async function buildXlsx(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "MDP";
  wb.created = FIXED_ZIP_DATE;
  wb.modified = FIXED_ZIP_DATE;

  // Key figures: one row per indicator, the value is a number.
  const key = wb.addWorksheet("Chiffres clés");
  frame(key, TITLE, 3);
  key.addRow([]);
  key.addRow(["Indicateur", "Valeur", "Unité"]);
  head(key, 7, 3);
  const keyCodes: [string, string][] = [
    ["observed", "#,##0"],
    ["interviews", "#,##0"],
    ["entries", "#,##0"],
    ["exits", "#,##0"],
    ["active_points", "#,##0"],
    ["completeness", "0.0"],
    ["timeliness", "0.0"],
    ["duplicates", "#,##0"],
    ["unresolved_locations", "#,##0"],
  ];
  keyCodes.forEach(([code, fmt], i) => body(key, 8 + i, [`{ind.${code}.label}`, `{ind.${code}.raw}`, `{ind.${code}.unit}`], [undefined, fmt, undefined]));
  key.columns = [{ width: 42 }, { width: 18 }, { width: 18 }];

  // Sites: one row per monitoring point.
  const sites = wb.addWorksheet("Sites");
  frame(sites, "Flux par point de suivi", 4);
  sites.addRow([]);
  sites.addRow(["Point de suivi", "Voyageurs observés", "Entrées", "Sorties"]);
  head(sites, 7, 4);
  body(
    sites,
    8,
    ["{site_table[].geo_name}", "{site_table[].ind.observed.raw}", "{site_table[].ind.entries.raw}", "{site_table[].ind.exits.raw}"],
    [undefined, "#,##0", "#,##0", "#,##0"],
  );
  sites.columns = [{ width: 36 }, { width: 22 }, { width: 16 }, { width: 16 }];

  // Origins: regions of origin of the entries.
  const origins = wb.addWorksheet("Origines");
  frame(origins, "Régions d'origine des entrées", 3);
  origins.addRow([]);
  origins.addRow(["Région d'origine", "Entrées", "Part"]);
  head(origins, 7, 3);
  body(origins, 8, ["{by_cat.origin_regions[].geo_name}", "{by_cat.origin_regions[].value_raw}", "{by_cat.origin_regions[].share}"], [undefined, "#,##0", undefined]);
  origins.columns = [{ width: 36 }, { width: 18 }, { width: 14 }];

  // Direction of flows and means of transport (two repeating rows, one below the other).
  const flows = wb.addWorksheet("Direction et transport");
  frame(flows, "Direction des flux et moyens de transport", 3);
  flows.addRow([]);
  flows.addRow(["Direction", "Voyageurs", "Part"]);
  head(flows, 7, 3);
  body(flows, 8, ["{by_cat.flow_direction[].geo_name}", "{by_cat.flow_direction[].value_raw}", "{by_cat.flow_direction[].share}"], [undefined, "#,##0", undefined]);
  flows.addRow([]);
  flows.addRow(["Moyen de transport", "Entretiens", "Part"]);
  head(flows, 10, 3);
  body(flows, 11, ["{by_cat.transport_modes[].geo_name}", "{by_cat.transport_modes[].value_raw}", "{by_cat.transport_modes[].share}"], [undefined, "#,##0", undefined]);
  flows.columns = [{ width: 36 }, { width: 18 }, { width: 14 }];

  const out = (await wb.xlsx.writeBuffer()) as unknown as Buffer;
  return normalizeZip(Buffer.from(out));
}

// ------------------------------------------------------------------------------------------------ main

if (process.argv[1]?.endsWith("build-demo-templates.ts")) {
  mkdirSync(OUT_DIR, { recursive: true });
  const docx = buildDocx();
  const xlsx = await buildXlsx();
  writeFileSync(join(OUT_DIR, DEMO_TEMPLATE_FILES.docx), docx);
  writeFileSync(join(OUT_DIR, DEMO_TEMPLATE_FILES.xlsx), xlsx);
  console.log(`Wrote ${DEMO_TEMPLATE_FILES.docx} (${docx.length} bytes) and ${DEMO_TEMPLATE_FILES.xlsx} (${xlsx.length} bytes) to ${OUT_DIR}`);
}
