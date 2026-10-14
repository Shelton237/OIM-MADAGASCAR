import PizZip from "pizzip";
import type { Db } from "@mdp/db";
import { getProviders, type IndicatorCatalogEntry } from "../providers";
import { parseChartTag } from "./charts";
import { xmlEscape } from "./chart-xml";
import type { ReportLocale } from "./i18n";
import { readLayoutOfProject } from "./preview";
import { classifyTag, LOOP_FIELDS, type Placeholder } from "./template";
import { FIXED_ZIP_DATE, normalizeZip } from "./zip";

/**
 * Placeholder catalogue of a project, for authors of templates who are not developers: every field the platform can
 * fill for this project (metadata, each indicator with its comparisons, loops, charts, alerts, layout sections, AI
 * drafts), a ready-to-paste snippet per field, a sample .docx holding all of them, and a check of an uploaded template
 * against the catalogue (unknown fields are reported before anyone generates a report).
 */

export type CatalogGroupKey = "meta" | "indicators" | "comparison" | "loops" | "charts" | "alerts" | "sections" | "ai";

export interface CatalogItem {
  /** Name of the field (as listed by the template inspection). */
  tag: string;
  /** What to paste in the template (a loop comes with its closing tag and typical inner fields). */
  snippet: string;
  /** What the field gives, in the requested language. */
  label: string;
}

export interface CatalogGroup {
  key: CatalogGroupKey;
  items: CatalogItem[];
}

export interface Catalog {
  locale: ReportLocale;
  /** False when no indicator list is available (provider not registered): indicator fields are then not checked. */
  indicatorsKnown: boolean;
  indicators: IndicatorCatalogEntry[];
  groups: CatalogGroup[];
}

const T = {
  fr: {
    projectName: "Nom du projet",
    projectCode: "Code du projet",
    periodLabel: "Libellé de la période",
    periodStart: "Début de la période",
    periodEnd: "Fin de la période",
    prevLabel: "Libellé de la période précédente (N-1)",
    prevStart: "Début de la période précédente",
    prevEnd: "Fin de la période précédente",
    geography: "Zones retenues",
    title: "Titre du rapport",
    version: "Numéro de version",
    states: "États des données inclus",
    asOf: "Date d'arrêt des données",
    notice: "Mention « Données provisoires » (vide si tout est validé)",
    value: (l: string) => `${l} : valeur`,
    labelOf: (l: string) => `${l} : libellé`,
    unitOf: (l: string) => `${l} : unité`,
    raw: (l: string) => `${l} : nombre brut (Excel)`,
    prev: (l: string) => `${l} : valeur de la période précédente`,
    delta: (l: string) => `${l} : écart avec la période précédente`,
    deltaPct: (l: string) => `${l} : écart en %`,
    byGeo: (l: string) => `${l} : une ligne par zone`,
    bySite: (l: string) => `${l} : une ligne par point de suivi`,
    byCat: (l: string) => `${l} : une ligne par catégorie, avec la part`,
    series: (l: string) => `${l} : une ligne par tranche de période`,
    siteTable: "Tableau : une ligne par point de suivi, tous les indicateurs",
    line: (l: string) => `${l} : courbe journalière`,
    lines: (l: string) => `${l} : courbes comparées`,
    lineSite: (l: string) => `${l} : courbe d'un point de suivi (remplacer SITE par son code)`,
    bar: (l: string) => `${l} : barres`,
    pie: (l: string) => `${l} : secteurs (parts)`,
    donut: (l: string) => `${l} : anneau (parts)`,
    alerts: "Alertes de la période : une ligne par alerte",
    alertsCount: "Nombre d'alertes de la période",
    sections: "Sections narratives du projet (texte, figures et graphiques)",
    ai: (t: string) => `Brouillon IA relu de la section « ${t} »`,
    sampleTitle: "Modèle d'exemple - tous les champs disponibles",
    sampleIntro:
      "Ce document liste chaque champ que la plateforme sait remplir pour ce projet. Gardez ceux dont vous avez besoin, mettez-les en forme comme vous le souhaitez (police, tableaux, couleurs), supprimez les autres, puis déposez le fichier comme modèle. Un champ s'écrit entre accolades, sans espace ni retour à la ligne à l'intérieur.",
    sampleGroups: {
      meta: "Informations générales",
      indicators: "Indicateurs",
      comparison: "Comparaison avec la période précédente",
      loops: "Tableaux et listes",
      charts: "Graphiques",
      alerts: "Alertes",
      sections: "Sections narratives",
      ai: "Rédaction assistée (brouillons relus)",
    } as Record<CatalogGroupKey, string>,
  },
  en: {
    projectName: "Project name",
    projectCode: "Project code",
    periodLabel: "Period label",
    periodStart: "Period start",
    periodEnd: "Period end",
    prevLabel: "Previous period label (N-1)",
    prevStart: "Previous period start",
    prevEnd: "Previous period end",
    geography: "Areas selected",
    title: "Report title",
    version: "Version number",
    states: "Data states included",
    asOf: "Data cut-off date",
    notice: "\"Provisional data\" notice (empty when everything is validated)",
    value: (l: string) => `${l}: value`,
    labelOf: (l: string) => `${l}: label`,
    unitOf: (l: string) => `${l}: unit`,
    raw: (l: string) => `${l}: raw number (Excel)`,
    prev: (l: string) => `${l}: value of the previous period`,
    delta: (l: string) => `${l}: change from the previous period`,
    deltaPct: (l: string) => `${l}: change in %`,
    byGeo: (l: string) => `${l}: one row per area`,
    bySite: (l: string) => `${l}: one row per monitoring site`,
    byCat: (l: string) => `${l}: one row per category, with its share`,
    series: (l: string) => `${l}: one row per period slice`,
    siteTable: "Table: one row per monitoring site, every indicator",
    line: (l: string) => `${l}: daily line`,
    lines: (l: string) => `${l}: lines compared`,
    lineSite: (l: string) => `${l}: line of one monitoring site (replace SITE with its code)`,
    bar: (l: string) => `${l}: bars`,
    pie: (l: string) => `${l}: pie (shares)`,
    donut: (l: string) => `${l}: doughnut (shares)`,
    alerts: "Alerts of the period: one row per alert",
    alertsCount: "Number of alerts of the period",
    sections: "Narrative sections of the project (text, figures and charts)",
    ai: (t: string) => `Reviewed AI draft of section "${t}"`,
    sampleTitle: "Sample template - every field available",
    sampleIntro:
      "This document lists every field the platform can fill for this project. Keep the ones you need, format them as you wish (font, tables, colours), delete the others, then upload the file as a template. A field is written between braces, without spaces or line breaks inside.",
    sampleGroups: {
      meta: "General information",
      indicators: "Indicators",
      comparison: "Comparison with the previous period",
      loops: "Tables and lists",
      charts: "Charts",
      alerts: "Alerts",
      sections: "Narrative sections",
      ai: "Assisted drafting (reviewed drafts)",
    } as Record<CatalogGroupKey, string>,
  },
};

const item = (tag: string, label: string, snippet = `{${tag}}`): CatalogItem => ({ tag, snippet, label });

/** Catalogue of a project in a language. */
export async function buildCatalog(db: Db, projectId: string, locale: ReportLocale): Promise<Catalog> {
  const t = T[locale];
  const provider = getProviders().report;
  const indicatorsKnown = typeof provider.listIndicators === "function";
  const indicators = (await provider.listIndicators?.({ projectId, locale })) ?? [];
  const layout = await readLayoutOfProject(db, projectId);

  const meta: CatalogItem[] = [
    item("project.name", t.projectName),
    item("project.code", t.projectCode),
    item("report.title", t.title),
    item("report.version", t.version),
    item("period.label", t.periodLabel),
    item("period.start", t.periodStart),
    item("period.end", t.periodEnd),
    item("geography.label", t.geography),
    item("data.states", t.states),
    item("data.as_of", t.asOf),
    item("data.notice", t.notice),
  ];
  const values: CatalogItem[] = [];
  const comparison: CatalogItem[] = [item("period.prev.label", t.prevLabel), item("period.prev.start", t.prevStart), item("period.prev.end", t.prevEnd)];
  const loops: CatalogItem[] = [];
  const charts: CatalogItem[] = [];
  const counts = indicators.filter((i) => i.kind !== "breakdown");
  for (const ind of indicators) {
    const c = ind.code;
    const l = ind.label;
    values.push(item(`ind.${c}`, t.value(l)), item(`ind.${c}.label`, t.labelOf(l)), item(`ind.${c}.unit`, t.unitOf(l)), item(`ind.${c}.raw`, t.raw(l)));
    comparison.push(item(`ind.${c}.prev`, t.prev(l)), item(`ind.${c}.delta`, t.delta(l)), item(`ind.${c}.delta_pct`, t.deltaPct(l)));
    if (ind.kind === "breakdown") {
      loops.push(item(`by_cat.${c}`, t.byCat(l), `{#by_cat.${c}}{geo_name} : {value} ({share}); {/by_cat.${c}}`));
      charts.push(item(`chart.bar.${c}`, t.bar(l)), item(`chart.pie.${c}`, t.pie(l)), item(`chart.donut.${c}`, t.donut(l)));
    } else {
      loops.push(
        item(`by_geo.${c}`, t.byGeo(l), `{#by_geo.${c}}{geo_name} : {value}; {/by_geo.${c}}`),
        item(`by_site.${c}`, t.bySite(l), `{#by_site.${c}}{geo_name} : {value}; {/by_site.${c}}`),
        item(`series.${c}`, t.series(l), `{#series.${c}}{period_start} - {period_end} : {value}; {/series.${c}}`),
      );
      charts.push(item(`chart.line.${c}`, t.line(l)), item(`chart.bar.${c}`, t.bar(l)));
    }
  }
  if (counts.length >= 2) {
    const pair = counts.slice(0, 2);
    charts.push(item(`chart.line.${pair[0]!.code}+${pair[1]!.code}`, t.lines(pair.map((p) => p.label).join(", "))));
  }
  if (counts.length) charts.push(item(`chart.line.${counts[0]!.code}@SITE`, t.lineSite(counts[0]!.label)));
  if (counts.length) {
    const cols = counts.slice(0, 3).map((i) => `{ind.${i.code}}`).join(" | ");
    loops.push(item("site_table", t.siteTable, `{#site_table}{geo_name} | ${cols}; {/site_table}`));
  }
  const groups: CatalogGroup[] = [
    { key: "meta", items: meta },
    { key: "indicators", items: values },
    { key: "comparison", items: comparison },
    { key: "loops", items: loops },
    { key: "charts", items: charts },
    {
      key: "alerts",
      items: [
        item("alerts", t.alerts, "{#alerts}{alert_indicator} - {alert_target} : {alert_severity}, {alert_value} ({alert_change}); {/alerts}"),
        item("alerts.count", t.alertsCount),
      ],
    },
  ];
  if (layout) {
    groups.push({
      key: "sections",
      items: [
        item(
          "report_sections",
          t.sections,
          "{#report_sections}{section_no}. {section_title} {#paragraphs}{para}{/paragraphs}{#figures}{figure_caption} {figure_chart}{/figures}{/report_sections}",
        ),
      ],
    });
    const ai = layout.sections.filter((s) => s.ai);
    if (ai.length) groups.push({ key: "ai", items: ai.map((s) => item(`ai.${s.key}`, t.ai(s.title))) });
  }
  return { locale, indicatorsKnown, indicators, groups };
}

export type TemplateIssueReason = "unknown_syntax" | "unknown_indicator" | "invalid_chart" | "not_breakdown";
export interface TemplateIssue {
  name: string;
  reason: TemplateIssueReason;
  detail?: string;
}

/**
 * Dry-run check of the fields of a template: unknown grammar, malformed charts, and (with a catalogue) indicator codes
 * the project does not have. Nothing is stored and nothing is generated.
 */
export function checkPlaceholders(placeholders: readonly Placeholder[], catalog: Catalog | null): TemplateIssue[] {
  const known = catalog?.indicatorsKnown ? new Map(catalog.indicators.map((i) => [i.code, i])) : null;
  const issues: TemplateIssue[] = [];
  const seen = new Set<string>();
  const push = (i: TemplateIssue) => {
    const key = `${i.name}|${i.reason}`;
    if (!seen.has(key)) {
      seen.add(key);
      issues.push(i);
    }
  };
  for (const p of placeholders) {
    const kind = classifyTag(p.name);
    if (kind === "other") {
      if (!LOOP_FIELDS.has(p.name)) push({ name: p.name, reason: "unknown_syntax" });
      continue;
    }
    if (kind === "chart") {
      const parsed = parseChartTag(p.name);
      if (!parsed.ok) {
        push({ name: p.name, reason: "invalid_chart", detail: parsed.reason });
        continue;
      }
      if (!known) continue;
      for (const code of parsed.ref.codes) {
        const ind = known.get(code);
        if (!ind) push({ name: p.name, reason: "unknown_indicator", detail: code });
        else if (parsed.ref.source === "by_cat" && ind.kind !== "breakdown") push({ name: p.name, reason: "not_breakdown", detail: code });
      }
      continue;
    }
    if (!known) continue;
    const m = /^(?:ind|by_geo|by_site|by_cat|series)\.([^.@]+)/.exec(p.name);
    if (m && !known.has(m[1] as string)) push({ name: p.name, reason: "unknown_indicator", detail: m[1] });
    else if (m && p.name.startsWith("by_cat.") && known.get(m[1] as string)?.kind !== "breakdown") push({ name: p.name, reason: "not_breakdown", detail: m[1] });
  }
  return issues;
}

// ------------------------------------------------------------------------------------------------ sample template

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const run = (text: string, o: { bold?: boolean; color?: string; size?: number; mono?: boolean } = {}) =>
  `<w:r><w:rPr>${o.mono ? '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/>' : ""}${o.bold ? "<w:b/>" : ""}${o.color ? `<w:color w:val="${o.color}"/>` : ""}${o.size ? `<w:sz w:val="${o.size}"/><w:szCs w:val="${o.size}"/>` : ""}</w:rPr><w:t xml:space="preserve">${xmlEscape(text)}</w:t></w:r>`;
/** Labels come from the configuration: braces would be read as fields, so they are dropped. */
const plainText = (s: string) => s.replace(/[{}]/g, "");
const para = (runs: string, style?: string) => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ""}${runs}</w:p>`;

/**
 * A .docx holding every field of the catalogue, one per paragraph with its description, ready to be trimmed and
 * formatted in Word, then uploaded. Each field sits in a single run (docxtemplater needs it). Deterministic.
 */
export function sampleTemplateDocx(catalog: Catalog): Buffer {
  const t = T[catalog.locale];
  const body: string[] = [];
  body.push(para(run(t.sampleTitle), "Title"));
  body.push(para(run(t.sampleIntro, { color: "595959" })));
  body.push(para(run("{data.notice}", { bold: true, color: "C00000" })));
  for (const g of catalog.groups) {
    if (!g.items.length) continue;
    body.push(para(run(t.sampleGroups[g.key]), "Heading1"));
    for (const it of g.items) {
      if (it.tag === "data.notice") continue;
      // Charts and section loops stand alone in their paragraph: the chart takes the width of the page.
      if (it.tag.startsWith("chart.") || it.tag === "report_sections") {
        body.push(para(run(plainText(it.label), { bold: true, size: 18 })));
        if (it.tag === "report_sections") {
          body.push(para(run("{#report_sections}")));
          body.push(para(run("{section_no}. {section_title}"), "Heading2"));
          body.push(para(run("{#paragraphs}")));
          body.push(para(run("{para}")));
          body.push(para(run("{/paragraphs}")));
          body.push(para(run("{#figures}")));
          body.push(para(run("{figure_caption}", { bold: true, size: 18 })));
          body.push(para(run("{figure_chart}")));
          body.push(para(run("{/figures}")));
          body.push(para(run("{/report_sections}")));
        } else if (!it.tag.endsWith("@SITE")) body.push(para(run(it.snippet)));
        else body.push(para(run(it.snippet.replace(/[{}]/g, ""), { mono: true, color: "595959", size: 18 })));
        continue;
      }
      body.push(para(`${run(`${plainText(it.label)} : `, { color: "595959", size: 18 })}${run(it.snippet)}`));
    }
  }
  const sect = '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr>';
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="${W}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body.join("")}${sect}</w:body></w:document>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="Arial" w:cs="Arial"/><w:sz w:val="20"/><w:szCs w:val="20"/><w:lang w:val="${catalog.locale === "fr" ? "fr-FR" : "en-GB"}"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="100" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style><w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:before="120" w:after="200"/></w:pPr><w:rPr><w:b/><w:color w:val="0033A0"/><w:sz w:val="40"/><w:szCs w:val="40"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="320" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:color w:val="0033A0"/><w:sz w:val="28"/><w:szCs w:val="28"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="200" w:after="80"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:style></w:styles>`;
  const zip = new PizZip();
  const add = (name: string, xml: string) => zip.file(name, xml, { date: FIXED_ZIP_DATE, createFolders: false });
  add(
    "[Content_Types].xml",
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>',
  );
  add(
    "_rels/.rels",
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  );
  add(
    "word/_rels/document.xml.rels",
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
  );
  add("word/document.xml", document);
  add("word/styles.xml", styles);
  return normalizeZip(zip.generate({ type: "nodebuffer", compression: "DEFLATE" }));
}
