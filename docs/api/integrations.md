# API Integrations: reports, AI narrative, outbound export, DHIS2, flat files

Owner: `backend-integrations`. Requirements: R-RP-1 to R-RP-8, R-IO-1 to R-IO-5, R-DH-1 to R-DH-4, R-VW-4, R-NF-10.
Conventions (session cookie, CSRF, error format, `x-request-id`) are those of `docs/api/users.md`. Base path `/api/integrations`.
Code: services in `apps/worker/integrations/src` (package `@mdp/integrations`), routes in `apps/web/app/api/(integrations)/integrations/`, zod schemas in `packages/shared/src/integrations.ts`, tables in `packages/db/src/schema-integrations.ts` (migrations `0060`, `0061`, `0073`, `0076`, `0085`). Decisions: ADR-0018 (AI providers), ADR-0020 (charts, PDF, scheduled distribution), ADR-0029 (validated data feed: the platform is the source of truth, Power BI a sharing layer).

## Errors specific to this area

Same envelope as core; the `code` is specific, the HTTP status comes from the core class.

| HTTP | `code` | Meaning |
|---|---|---|
| 422 | `state_not_exportable` | Requested data states are outside the target's exportable list (`details.refused`, `details.exportable`) (R-VW-4) |
| 409 | `live_disabled` | Live transmission not enabled on the target (set `liveEnabled` once the instance is validated); dry-run still works |
| 409 | `target_disabled`, `template_inactive`, `not_retryable`, `not_ready` | State conflicts |
| 422 | `invalid_template`, `unsupported_format`, `render_failed`, `invalid_config`, `duplicate_mapping`, `schedule_required`, `unknown_connector`, `unknown_section`, `no_narrative_section`, `payload_not_aggregate`, `wrong_project` | Invalid input |
| 422 | `period_mismatch_target` | `POST /export-jobs`: the period is not exactly one period of the target's `periodType` (one day, ISO week Monday-Sunday, calendar month, quarter or year); `details.periodType`, `details.period` (audit AUD-02) |
| 422 | `schedule_period_mismatch` | Target create/update: a scheduled target whose `schedule.periodType` differs from the connector `periodType` (`details.schedulePeriodType`, `details.periodType`) (P-OFF-07) |
| 422 | `invalid_mapping` | `PUT .../mappings` or `.../unit-mappings`: a value the target would reject; `details` lists `{ index, field, value, code: invalid_uid\|unknown_option, message }` (DHIS2: AUD-05, AUD-06) |
| 409 | `ai_disabled`, `ai_not_configured` | AI not enabled for the project / no provider configured |
| 409 | `pdf_unavailable`, `mail_not_configured`, `distribution_not_configured` | No PDF conversion service (`PDF_CONVERTER_URL`), no SMTP (`SMTP_HOST`), no saved recipients for a manual send |
| 422 | `provisional_not_allowed`, `trigger_required`, `recipients_required`, `unknown_recipient`, `annex_template_required`, `annex_template_invalid`, `annex_single_format` | Distribution settings refused: report states other than validated/published without `allowProvisional`, no schedule nor publication trigger, no recipient, a user recipient unknown in the country, no (valid) template for the other office format, two other office formats at once |
| 404 / 410 | `not_found` / `link_expired` | Signed download link of a distribution e-mail invalid (or unknown version) / expired |
| 422 | `credentials_required` | `PUT /ai/provider` moves the endpoint to another origin (scheme, host or port) without a new `apiKey` (or `apiKey: null`): the stored key is never sent to a new origin (`details.previousOrigin`, `details.origin`) |
| 500 | `ai_provider_error` | Provider did not answer or answered nothing usable (`details.reason`: `unauthorized`, `not_found`, `bad_request`, `rate_limited`, `provider_unavailable`, `timeout`, `network`, `provider_refused`, `max_tokens`, `empty_answer`, `invalid_answer`); the report is untouched and can be generated without narration. (The core error union has no 502.) |
| 501 | `provider_unavailable` | The indicator-values or exportable-batches provider is not registered yet |
| 401 | `token_missing`, `token_invalid`, `token_revoked`, `token_expired` | Validated data feed: no usable partner token (`WWW-Authenticate: Bearer realm="mdp-feed"`) |
| 403 | `scope_denied` | Feed: the token may not read this collection |
| 422 | `invalid_filter`, `invalid_query`, `expiry_in_past` | Feed: unsupported `$filter` / query option; token expiry in the past |
| 429 | `rate_limited` | Feed: requests per token and minute exceeded (`Retry-After`) |

## Permissions

| Operation | Required |
|---|---|
| Templates upload / edit / download file, AI provider (and its connection test), enable AI and set the drafting context of a project, connectors and export targets (create, edit, mappings, test) | `settings:manage` or `connector:manage` (administrator) |
| Create report, generate a version, AI payload preview, AI draft, review draft | `report:draft` on the project |
| Read reports, versions, sections, drafts; download a version | `project:read` / `data:read` on the project |
| Read the distribution and the sendings of a report, the field catalogue and the sample template | `project:read` on the project |
| Save the distribution of a report, send it now | `report:publish` on the project (an automatic send also needs its author to still hold it) |
| Check a template file (dry run, nothing stored) | `report:draft` on the project |
| Create export job (dry run or live), list/read jobs, payload (and its download as a JSON file), retry, artifact | `export:run` on the project |
| Feed tokens: list, create, read, revoke, access journal | `project:update` on the project (administrator, project manager) |
| Read the feed itself | A partner token (no session), see "Validated data feed" |

Every write goes through `recordAudit` in the same transaction. Actions: `report_template.upload|update`, `report.create`, `report.generate.request|complete|failed`, `report.download`, `report.distribution.update`, `report.delivery.request|sent|blocked|failed|retry_scheduled` (recipients, period, files with SHA-256, `delivery: "links"` when links replaced the attachments), `report.download.link` (download through a signed link, no actor), `ai.provider.update`, `ai.provider.test`, `ai.project.toggle`, `ai.project.context`, `ai.payload.send`, `ai.draft.accept|reject|edit` (with `unverifiedNumbers`), `export_target.create|update|test`, `export_mapping.replace`, `export_unit_mapping.replace`, `export.dry_run.request`, `export.job.request|complete|retry_scheduled`, `export.artifact.download`, `export.payload.download`, `feed.token.create|revoke`, `feed.read` (one event per token and UTC day, see below). Job completion events carry target, mode, outcome, attempt, `payloadSha256` and row count (R-IO-3). Secrets never appear in audit values.

## Reports (R-RP-1 to R-RP-8)

Placeholders are single-brace flat names, identical in DOCX, PPTX (text boxes and tables of the slides, ADR-0024) and XLSX templates:

| Placeholder | Meaning |
|---|---|
| `{ind.CODE}` / `{ind.CODE.raw}` | Formatted value / raw number of indicator CODE for the whole scope (geography `*` of the provider) |
| `{ind.CODE@GEO}`, `{ind.CODE.label}`, `{ind.CODE.unit}` | Value for one geography, label, unit |
| `{ind.CODE.n}` (`.n.raw`) | Reference population of the figure: the provider's `base` (ratios, shares), else the value itself for a `count` indicator, else `-`. Every figure of a dashboard can quote its n |
| `{ind.CODE.perObservedDay}`, `{ind.CODE.observedDays}`, `{ind.CODE.perDay}`, `{period.days}` (each number also `.raw`) | Daily average over the days actually observed (days of the period for which the daily series of the indicator has a value), their number, the average over the calendar days of the period, and that number of days. Rounded to one decimal; `-` when nothing was observed. Label the figure as such in the template ("per observed day") |
| `{#by_geo.CODE}...{/by_geo.CODE}` | Loop over geographies; inside `{geo_code} {geo_name} {value} {value_raw} {state}` |
| `{#by_site.CODE}...{/by_site.CODE}`, `{#by_cat.CODE}...{/by_cat.CODE}` | Same loop over monitoring sites, or over the categories of a breakdown indicator (largest first). Inside: `{geo_code} {geo_name} {value} {value_raw} {state} {share} {share_n} {n} {n_raw}` (`share`: percentage of the base `*`, one decimal; `share_n`: the same with its denominator, "38,2 % (sur 1 234)" / "38.2 % (of 1,234)"; `n`: reference population of the row) |
| `{#site_table}...{/site_table}` | One row per monitoring site holding every indicator: inside `{geo_code} {geo_name} {ind.CODE} {ind.CODE.raw} {ind.CODE.n}` |
| `{#series.CODE}...{/series.CODE}` | Loop over period slices; inside `{period_start} {period_end} {value} {value_raw}` |
| `{project.name} {project.code} {period.label} {period.start} {period.end} {geography.label} {report.title} {report.version} {data.states} {data.as_of} {data.notice}` | Metadata. `data.notice` is non-empty when non-exportable states are included |
| `{ai.KEY}` | AI draft for section KEY, always prefixed with a draft mark |
| `{fig}`, `{tab}` | Automatic numbering of figures and tables: each occurrence becomes the next number (1, 2, 3...) in reading order of the body (Word), of the slides in presentation order (PowerPoint) or of the cells (Excel). Write "Figure {fig} - ..." in the caption |
| `{ind.CODE.prev}`, `{ind.CODE.delta}`, `{ind.CODE.deltaPct}` (alias `{ind.CODE.delta_pct}`; each also `.raw`), `{period.prev.label}`, `{period.prev.start}`, `{period.prev.end}` | Previous period (N-1): value, absolute change (signed) and relative change in % (one decimal), same states and scope. Whole calendar months give the same number of months just before (month, quarter, year); anything else the same number of days just before (a week gives the ISO week label). `-` when a value is missing |
| `{#alerts}...{/alerts}`, `{alerts.count}` | Threshold alerts whose window overlaps the period (critical first). Inside: `{alert_indicator} {alert_code} {alert_target} {alert_severity} {alert_status} {alert_value} {alert_value_raw} {alert_baseline} {alert_change} {alert_window} {alert_raised}`; severity and status in the report language |
| `{chart.line.CODE}`, `{chart.line.CODE1+CODE2}`, `{chart.line.CODE@SITE}` | Native Word line chart of the daily series of the period (up to 6 indicators; whole scope or one monitoring site by code) |
| `{chart.bar.CODE}`, `{chart.pie.CODE}`, `{chart.donut.CODE}` (or `chart.KIND.by_geo|by_site|by_cat.CODE`) | Horizontal bars (15 largest), pie or doughnut (8 slices, the rest grouped): categories of a breakdown indicator, else one value per monitoring site, else per administrative unit, or the source named |
| `{chart.bar.CODE1+CODE2}` (up to 6), `{chart.pie.CODE1+CODE2+CODE3}`, `{chart.donut...}` (up to 8) | Several indicators on one chart. Bars when every indicator has rows (categories, sites or units): stacked bars, one series per indicator over the union of the categories (women and men by age group). Otherwise one bar, or one slice, per indicator from its whole-scope total (entries, exits, in transit) |

PPTX: the tags live in the text boxes and the table cells of the slides; a tag that PowerPoint split over several runs is put back together; a `{#loop}` opened in a cell and closed in another cell of the same row repeats the row (`{#site_table}`, `{#alerts}`); a shape (text box, rectangle) whose text is only a `{chart.*}` tag is replaced by a native chart of the same position and size (see "Charts in generated documents"); when the figures include provisional data, every slide also receives a draft stamp ("BROUILLON - données provisoires, non validées" / "DRAFT - provisional data, not validated") besides `{data.notice}`. Notes, layouts and masters are not filled.

XLSX: a row containing `{by_geo.CODE[].field}` (or `by_site`, `by_cat`, `series`, `alerts`, `site_table[].ind.CODE.raw`) is repeated once per element; a cell holding only a `.raw`/`value_raw` tag receives a number.

Language (R-RP-1, ADR-0030): `parameters.locale` is one of `fr`, `en`, `mg` (`REPORT_LOCALES` of `@mdp/shared`), chosen on the Reports screen independently of the interface language (which stays French or English). The texts the platform writes itself (provisional notice, draft marks, "section to be written", staff counts, numbers in words, chart labels, alert severities) follow it (`apps/worker/integrations/src/reports/i18n.ts`, `reportMessages`; a parity test keeps the three tables aligned). Formats: numbers `fr-FR` / `en-GB` / `fr-MG` (Malagasy documents of the administration follow the French conventions: space for thousands, comma for decimals), dates `fr-FR` / `en-GB` / `mg-MG` (Malagasy month names come from ICU: Janoary, Febroary, Martsa...; should a runtime lack the `mg` locale, a home-made month table would replace it, see the ADR), `%` preceded by a no-break space except in English, Excel number formats with the French LCID for Malagasy (Office has none), `w:lang` / `a:rPr lang` set to `mg-MG`. Labels coming from the configuration (sections, captions, indicator names) are written as configured; an indicator without a Malagasy name keeps its French one (fallback of the analytics provider). The language is part of the report identity on the screen: the same template and period in another language is another report, with its own drafts and versions.

Generation is done by the application only (docxtemplater core, MIT, for Word and PowerPoint; exceljs). Archives are rewritten canonically (sorted entries, fixed dates, no clock), so two generations with the same template, parameters and data are byte-identical (tested). Only the version number and `data.as_of` come from stored state. A language model never writes the file.

| Method and path | Result |
|---|---|
| `GET /report-templates?projectId=` | `{ items: Template[] }` (active only with `projectId`; admin without it sees all, `includeInactive`) |
| `POST /report-templates` multipart `file` (.docx/.xlsx/.pptx, 10 MB max), `name?` | `201 Template`. Same name = next version, older versions stay usable. Malformed placeholders: 422 `invalid_template`. The body is read with a byte cap before parsing (`422 "File too large"`, Content-Length or not); the archive is checked before any parser: more than 1000 entries or more than 50 MB once inflated, `422 archive_too_large`; ZIP64, encrypted or non-deflate archives, `422 invalid_template` |
| `GET|PATCH /report-templates/:id`, `GET /report-templates/:id/file` | Template `{ id, name, format, version, sha256, sizeBytes, placeholders: [{ name, kind }], active, createdAt }`; PATCH `{ name?, active? }`; file download (admin) |
| `GET /report-settings?projectId=` | `{ templates, ai: { provider: { endpoint, model, credentialsSet } \| null, enabledForProject } }` |
| `GET /reports?projectId=`, `POST /reports` | `POST { projectId, templateId, title, parameters }` -> `201 Report` |
| `GET /reports/:id` | Report with `versions[]` |
| `GET /report-templates?projectId=` (Reports screen) | Same list, but `placeholders` come as `[{ key, title, kind: generated\|template\|manual }]` (values and loops are `generated`, `ai.*` fields `manual`; labels, units and raw variants are left out) |
| `GET /reports/:id/sections` | `{ items: [{ id, title, kind: generated\|ai_draft\|unknown, placeholder }] }` derived from the template |
| `POST /reports/:id/versions` `{ parameters?, includePendingDrafts? }` | `202` version `queued`; the worker generates it. Poll `GET /reports/:id/versions` |
| `GET /reports/:id/versions` | `{ items: Version[] }`: `{ id, versionNo, status, parameters, dataState: { states, provisional, dataAsOf, batchIds, valueCount, valuesSha256 }, templateId, templateSha256, fileName, fileSha256, fileSize, warnings, aiDraftIds, requestedBy, createdAt, finishedAt, error }` (R-RP-8) |
| `GET /reports/:id/versions/:versionId/file` | DOCX/XLSX download, audited |
| `POST|GET /reports/:id/runs` | Aliases of `versions` in the shape of the Reports screen: `{ id, reportId, versionNo, status, createdAt, author, parameters (+ templateName), provisionalShare (null), dataState, files: [{ format: docx\|xlsx\|pptx\|pdf, name }], pdfRequested, deliveryId, error }`. `POST` body also accepts `pdf: true` (409 `pdf_unavailable` without conversion service) |
| `GET /report-runs?limit=&offset=` | Versions of every report, all projects together, most recent first: `{ items: [run + { reportTitle, projectId, projectName }], total }` (`run` in the shape of `GET /reports/:id/runs`; `limit` 50 by default, 200 at most). Limited to the projects on which the caller holds `data:read`, the right asked by the download below; the files are not part of the answer |
| `GET /report-runs/:versionId/download?format=` | Same file, found by the version id alone; `format` must match the file (404 otherwise), `pdf` returns the PDF copy; audited |

`parameters`: `{ period: { start, end, label, type }, geographyCodes?, indicatorCodes?, states (default validated, published), locale (fr|en|mg, default fr) }`. Any state outside validated/published marks the version provisional.

Sections (`GET /reports/:id/sections`) are returned as `{ id, key, title, kind: generated\|template\|manual, placeholder, hasData, aiDraftStatus }`.

When `indicatorCodes` is not given, a version fetches the indicators its template refers to (`ind.*`, `by_geo.*`, `by_site.*`, `by_cat.*`, `series.*`), which is how breakdown indicators (categories) reach a report.

Not provided: HTML preview endpoint, charts in headers and footers of a Word template (the tag is emptied), native charts in Excel (see "Charts").

## Reports screen contract (structured preview, manual sections, AI switch)

Paths are exactly those called by `apps/web/features/reports/api.ts`. Permissions: reading needs `project:read`, writing needs `report:draft` on the project.

Layout. The sections of the screen (mock-up `docx/mdp-v2.html`: SECS) come from the project configuration `projects.settings.reports.layout` (zod schema `reportLayoutSchema`, `apps/worker/integrations/src/reports/layout.ts`): `{ runningTitle, sections: [{ key, title, state: generated|template|manual, site?, ai?, aiInstruction?, blocks: [...] }] }`. `aiInstruction` (500 characters) is what the AI first draft of the section should cover; without it a generic, domain-neutral instruction is sent. A paragraph is a text with `{name}` tokens; each token is declared under `values` and computed from the indicators of the project (value, ratio, share of a category, list of categories, staff of the sites, period). No figure is written in the code of the routes. Without a layout the sections are the fields of the template (previous behaviour).

| Method and path | Result |
|---|---|
| `GET /report-templates?projectId=` | Each template also carries `sections: [{ key, title, kind: generated\|template\|manual }]` (from the project layout; `placeholders` keeps the same list when a layout exists) |
| `GET /reports/:id/sections` | `{ items: [{ key, title, kind, hasData, aiDraftStatus }] }` in layout order (`kind`: generated = "Généré", template = "Modèle", manual = "À rédiger") |
| `GET /reports/:id/preview?section=KEY` | `SectionPreview` below; `section` defaults to the first one |
| `PUT /reports/:id/sections/:s` `{ body }` | `{ savedAt }`; only for `manual` sections (409 `section_not_manual` otherwise); text up to 50 000 characters; audited (`report.section.save`) |
| `GET /ai-settings?projectId=` | `{ allowed, enabled, provider, model }`: `allowed` = the administrator allowed AI for the project (`PUT /projects/:id/ai`) and a provider is configured for the country; `enabled` = the switch of the screen, false by default and always false while not allowed; `provider` = host name of the endpoint |
| `PUT /ai-settings` `{ projectId, enabled }` | Same shape. Needs `report:draft`; switching on is refused (409 `ai_disabled`) while not allowed; audited (`ai.project.toggle`) |
| `POST /ai-payload` `{ projectId, templateId, parameters, sections? }` | `{ provider (endpoint), model, protocol, payload, payloadSha256, systemPrompt, sections }`: exactly what would be sent (aggregates only, and the instructions), nothing is sent or logged. 409 `ai_disabled` unless allowed and switched on |
| `POST /reports/:id/ai-draft` `{ confirmPayloadReviewed: true, sections? }` | `201 { payloadLogId, drafts, items: SectionPreview[] }` (one preview per drafted section). Only sections open to AI (`ai: true` in the layout, or `{ai.KEY}` fields of the template) |
| `PATCH /reports/:id/sections/:s/ai-draft` `{ action: accept\|reject\|edit, text? }` | The updated `SectionPreview` of section `s` |

`SectionPreview`:

```
{
  key, title, kind: generated|template|manual,
  index (1-based), total, footer: "4 / 10",
  runningTitle: "Madagascar - Tableau de bord du suivi des mouvements de population",
  provisional: boolean,                       // parameters include states outside validated/published
  dataState: { states, provisional, dataAsOf },
  blocks: [
    { type: "heading", text },
    { type: "text", parts: [{ text, computed?: true, source?: "indicator code (scope)" }] },   // computed parts are highlighted
    { type: "figure", kind: "line", caption, alt, summary,
      series: [{ key, label, points: [{ x: "2026-03-02", y: 120 }] }] },
    { type: "figure", kind: "bars", caption, alt, summary,
      bars: [{ key, label, value, display: "38 %" }] },
    { type: "manual", body, savedAt }          // section to be written by a person
  ],
  aiDraft: { text, model, generatedAt, status,           // newest non rejected draft of the section; always a draft
             checks: { unverifiedNumbers: ["41 200"] } } | null   // numbers of the text absent from the payload sent
}
```

Controls kept: values are aggregates computed with the registered providers and the states of the report parameters (nothing outside them); `provisional` is explicit whenever states outside validated and published are included; no individual record is read; AI is off until the administrator allows it and the switch is on, and a draft never enters a section or a file before a person accepts or edits it; nothing is published automatically. A value that cannot be computed is shown as `-` (computed part), never invented.

Layout tokens (`values` of a section): `period` (pattern with `{from}` `{to}`), `scalar` (indicator, optional site, `int|words|decimal`, suffix), `ratio` (numerator over the sum of parts, as "pour cent" or "%"), `unitShare` (value of an administrative unit over the whole scope), `categories` (main categories of a breakdown with their shares: "Boeny (96 %), Melaky (3 %)"), `categoryShare`, `siteShares` (share of a category at each site of the layout), `siteRank`, `staff` (enumerators and supervisors of the site pages), `siteText` (description from the site pages, not highlighted). Blocks: `heading`, `paragraph` (`**bold**` allowed, `tone: muted`), `line` (daily series of indicators, whole scope or one site), `bars` (categories of a breakdown or one share per site), `manual`. The demonstration layout is `packages/db/scripts/demo/report-layout.ts`.

Word export of a project with a layout: a template that contains the loop `{#report_sections}` (`{section_no} {section_title}`, `{#paragraphs}{para}{/paragraphs}`, `{#figures}{figure_caption}{#figure_lines}{line_label} {line_value}{/figure_lines}{/figures}`) receives the same ten sections as the screen: a figure becomes its caption, a native chart where the template has `{figure_chart}` inside `{#figures}` (line chart of the daily series, horizontal bars of the shares), and one line per series (period total) or bar. Text saved in a manual section is inserted; otherwise "(Section à rédiger par la mission.)" ("(Section to be written by the mission.)" in English). An accepted or edited AI draft is added with the mark "Brouillon IA - relu" / "AI draft - reviewed".

## Charts in generated documents (R-RP-2, ADR-0020)

No paid module: the chart tags (`{chart.*}`, `{figure_chart}`) are filled with a marker during the docxtemplater pass, then `embedCharts` (`src/reports/chart-docx.ts`) replaces each marker of the document body by an inline DrawingML chart: part `word/charts/chartN.xml` with cached values (`chart-xml.ts`), its relationships, an embedded workbook `word/embeddings/mdp-chart-N.xlsx` holding the same data (Word "Edit data" works), the content types and the relationship of the document. Everything is generated without clock or randomness, so generations stay byte-identical (R-RP-3).

PowerPoint (`embedChartsPptx`, `src/reports/chart-pptx.ts`, ADR-0024): the same chart parts under `ppt/charts/chartN.xml`, `ppt/charts/_rels/`, `ppt/embeddings/mdp-chart-N.xlsx`, the relationship added to `ppt/slides/_rels/slideN.xml.rels` and the content types. The shape (`p:sp`) carrying the marker is replaced by a `p:graphicFrame` with the shape's `a:off`/`a:ext`, so the template author sizes the chart by sizing the shape; the chart space has no fill (the slide design shows through). A marker in a table cell, in the notes or in a layout is removed.

| Kind | Drawing | Labels |
|---|---|---|
| `line` | Lines without markers, category axis = days of the period (`02/03` French, `2 Mar` English), value axis from 0, legend at the bottom when several series | - |
| `bar` | Horizontal bars, largest first (layout bars keep their order), value axis hidden; several indicators: stacked bars (`grouping=stacked`, overlap 100), legend at the bottom | Value at the end of each bar, inside the segments when stacked |
| `pie`, `donut` | Slices separated by the background colour, legend on the right | Percentage of each slice (outside for a pie, in a box on a doughnut) |

Number formats carry the language of the report (`[$-40C]#,##0` French: "13 203", `[$-809]#,##0` English: "13,203"; shares `0\ %` / `0%`; layout percentages `0" %"` / `0"%"`). A chart without data writes "(Aucune donnée pour ce graphique.)" / "(No data for this chart.)". The drawing carries a text alternative (`descr`): title and values.

Colours: `projects.settings.reports.charts` (schema `chartStyleSchema`, every key optional): `palette` (1 to 12 colours `RRGGBB`, series and slices in order), `text` (labels, legend, title), `grid` (gridlines, axis line), `background` (chart area and slice borders). Defaults: palette `0033A0, 418FDE, 00A3AD, F2A900, D22630, 5C2D91, 3A913F, 7A7A7A`, text `404040`, grid `D9D9D9`, background `FFFFFF`. An invalid value falls back to the defaults.

Excel: exceljs cannot write charts. A chart tag in an Excel template writes "Graphique : voir l'onglet « Graphique N »" and adds a sheet `Graphique N` (`Chart N`) with the title, the text alternative and a table (categories, one numeric column per series, formatted) from which an Excel chart can be drawn in two clicks. Documented limitation.

## PDF copies (ADR-0020)

Optional. `PDF_CONVERTER_URL` (web and worker) points to a Gotenberg-compatible service (Compose service `gotenberg`, profile `pdf`, internal network only; procedure `docs/runbooks/configurer-pdf.md`). The code depends on the `PdfConverter` interface (`reports/pdf.ts`); `GotenbergPdfConverter` is its only implementation, built by `pdfConverterFromEnv`. The URL is checked before use: https always, plain http only towards loopback, a single-label host (Docker service name), a private IPv4 address or with `INTEGRATIONS_ALLOW_HTTP=true`; no credentials, query or fragment; otherwise PDF is considered not configured. Redirects are refused; `PDF_CONVERTER_TIMEOUT_SECONDS` (5 to 600, default 120) bounds each conversion. A version requested with `pdf: true` (screen: "Exporter en PDF" when the service exists; distribution with the PDF format) is generated as usual, then its file is sent as multipart field `files` to `POST {PDF_CONVERTER_URL}/forms/libreoffice/convert`; the answer must start with `%PDF-` and stay under 50 MB. The PDF is stored on the version (`pdfFileName`, `pdfSha256`) and listed in `files`. A PowerPoint version is converted the same way (LibreOffice Impress, native charts rendered). A conversion failure leaves the Word/Excel/PowerPoint file usable and adds the warning `pdf_failed` (or `pdf_unavailable` when the service is not configured). The PDF is not byte-deterministic (LibreOffice); the reference hash of a version stays the one of its Word/Excel file. `PDF_CONVERTER_URL` empty: the screen keeps the browser print of the preview and hides the PDF format of the distribution.

## Scheduled reports and distribution (bulletins)

A report (the entity of a template, a period and states) may be distributed by e-mail. Settings (`reports.distribution`, migration 0076):

```
{ enabled, schedule: { frequency: daily|weekly|monthly, hour, minute (UTC), weekday? (1-7), dayOfMonth? (1-28), periodType: weekly|monthly|quarterly|yearly } | null,
  onPublish, recipients: [email] (50 max, plain addresses, lower-cased, blind copies),
  recipientUserIds: [uuid] (50 max, users of the country; address read at send time, only while active and reader of the project),
  allowProvisional (default false: explicit permission to distribute a report whose states include provisional data),
  formats: [docx|xlsx|pptx|pdf] (1 to 4), annexTemplateId (template of one other office format, required when that format is chosen; two other office formats answer 422 `annex_single_format`) }
```

| Method and path | Result |
|---|---|
| `GET /reports/:id/distribution` | `{ reportId, templateFormat, distribution (+ configuredBy, updatedAt) \| null, nextRunAt, eligible, capabilities: { pdf, mail } }`. `eligible`: the report states are validated/published only; `provisional`: the opposite (distribution then needs `allowProvisional`) |
| `PUT /reports/:id/distribution` | Same shape. `report:publish`. Refused: provisional states without `allowProvisional` (422 `provisional_not_allowed`), unknown user recipient (`unknown_recipient`), `enabled` without schedule nor `onPublish` (`trigger_required`), `enabled` without recipient (`recipients_required`), other office format without its template (`annex_template_required`, `annex_template_invalid`), PDF without service (409 `pdf_unavailable`). Audited (`report.distribution.update`, previous and new settings) |
| `POST /reports/:id/deliveries` `{ period? }` | `202` delivery `queued`: the report period (or `period`), the saved recipients and formats. `report:publish`; 409 `distribution_not_configured`, `mail_not_configured`; 422 `provisional_not_allowed` |
| `GET /reports/:id/deliveries` | `{ items: [{ id, reportId, trigger: manual\|scheduled\|on_publish, period, recipients, formats, status, reason, error, attempts, files: [{ name, format, sha256, size }], runIds, createdAt, finishedAt }] }` |

Triggers: `scheduled` creates, when `reports.next_run_at` is due, one delivery for the last complete period of `periodType` (same rule as the scheduled exports, `export/periods.ts`), then moves `next_run_at` (compare-and-set, safe with several workers). `onPublish` reads the batches (`datasets`) of the project published since `publish_watermark` (set when the trigger is switched on, so earlier publications are not sent) and creates one delivery per period of those batches (the report period when a batch has no dates). `enqueueOnPublishReports(db, { projectId, period })` does the same for a direct call from the workflow. An automatic trigger sends a period at most once per report (unique index); a manual send can be repeated.

Processing (worker): a queued delivery gets its versions (the report template with `pdfRequested` when PDF is asked, plus the annex template if any; `deliveryId` set, AI drafts pending excluded), generated with the other versions, then the e-mail is sent with nodemailer through the `SMTP_*` settings (`createReportMailer`, `apps/worker/core/channels.ts`): recipients in blind copy, the sender as visible recipient, subject `{title} - {period label}`, a body with the period, the basis ("lots validés et publiés (N soumissions)") and the data cut-off, the files attached. The e-mail is written in French or English (`mailMessages`: the report language when it is one of them, French for a Malagasy report, which the body then states: "Langue du document : malagasy."); the attached files are in the language of the report (ADR-0030). When the attachments together exceed `REPORT_MAIL_ATTACH_MAX_MB` (8 by default), the e-mail carries signed download links instead (`GET /api/integrations/report-files/:versionId/:format?exp=&sig=`, HMAC-SHA256 with a key derived from `SECRET_KEY`, valid `REPORT_LINK_TTL_HOURS`, 168 by default; no session needed, each download audited `report.download.link`; built on `APP_BASE_URL`). A report that includes provisional data and whose distribution allows it carries a warning at the top of the e-mail, and the "provisional data" notice in the file. Status: `queued`, `generating`, `retry_wait` (SMTP refusal: again after 1 then 5 minutes, 3 attempts), `sent`, `blocked`, `failed`, with `reason`:

| Reason | Status | Meaning |
|---|---|---|
| `provisional_data` | blocked | A version includes states other than validated and published and the distribution does not allow it (R-VW-1) |
| `ai_draft_not_reviewed` | blocked | An AI draft written for this period waits for review (R-RP-5). A reviewed draft of another period is never inserted in an automatic or sent version |
| `not_authorised` | blocked | The person who configured an automatic send no longer holds `report:publish` on the project |
| `generation_failed`, `pdf_unavailable`, `no_file`, `no_recipients`, `attachment_too_large` (files above `REPORT_MAIL_ATTACH_MAX_MB` and no link possible: `APP_BASE_URL` or `SECRET_KEY` missing), `mail_not_configured`, `mail_error`, `configuration`, `unexpected` | failed | The cause; nothing is sent |

Blocked and failed deliveries are never sent later on their own: fix the cause, then "send now".

## Template authoring (catalogue, sample, check)

| Method and path | Result |
|---|---|
| `GET /report-catalog?projectId=&locale=fr\|en\|mg` | `{ locale, indicatorsKnown, indicators, groups: [{ key: meta\|indicators\|comparison\|loops\|charts\|alerts\|sections\|ai, items: [{ tag, snippet, label }] }] }`: every field the project can fill, with the text to paste (loops with their closing tag and usual inner fields) and a description in the language asked. Indicators come from `ReportDataProvider.listIndicators` |
| `GET /report-catalog/sample?projectId=&locale=fr\|en\|mg&format=docx\|pptx` | `.docx` (default) holding every field of the catalogue with its description (file `modele-exemple-`, `sample-template-` or `modely-ohatra-<code>`), or `.pptx`: an A4 portrait deck (cover, key figures with n and daily averages, one shape per chart with a numbered caption, site and alert tables with a repeated row, the other fields as text) coloured with the first colour of the project palette and its text colour (`settings.reports.charts`), without any image or logo. Both are valid templates (deterministic) |
| `POST /report-templates/validate` multipart `file`, `projectId`, `locale?` | `{ format, placeholders, issues: [{ name, reason: unknown_syntax\|unknown_indicator\|invalid_chart\|not_breakdown, detail? }], ok }`. Nothing stored; malformed placeholders: 422 `invalid_template` |
| `POST /report-templates` (upload) | Also returns `issues` (grammar and charts only, without project) |

## AI narrative (R-RP-4 to R-RP-7)

Disabled by default. Enabled per project by an administrator; the provider is configured per country (ADR-0018, procedure `docs/runbooks/configurer-ia.md`). Code: `apps/worker/integrations/src/ai/` (`client.ts` interface and factory, `transport.ts`, `protocols/openai-chat.ts`, `protocols/anthropic.ts`, `prompt.ts`, `payload.ts`, `numbers.ts`, `service.ts`).

| Method and path | Result |
|---|---|
| `GET|PUT /ai/provider` (admin) | `{ configured, protocol, endpoint, model, apiVersion, timeoutSeconds, maxOutputTokens, temperature, credentialsSet, credentialsHint, updatedAt }`. PUT `{ protocol, endpoint?, model, apiVersion?, apiKey?, timeoutSeconds?, maxOutputTokens?, temperature? }` (below) |
| `POST /ai/provider/test` (admin) | Tiny synthetic request (no project data) to the saved provider through the same client and structured output: `{ ok, latencyMs, model, error?, message?, structured? }`. Audited (`ai.provider.test`); never returns the key. 409 `ai_not_configured` without a provider |
| `GET|PUT /projects/:projectId/ai` | `{ projectId, enabled, context: { fr, en } \| null }`; PUT `{ enabled?, context?: { fr?, en? } }` (at least one; 2000 characters per language) is administrator only. `context` is appended to the system prompt of the project's drafts |
| `GET /reports/:id/ai-payload?sections=a,b` | Exact payload and system prompt that would be sent, payload SHA-256, provider (endpoint, model, protocol). Sends and logs nothing |
| `POST /reports/:id/ai-draft` `{ sections?, confirmPayloadReviewed: true }` | `201 { payloadLogId, drafts[] }`; drafts are `pending`, `isDraft: true`, with `checks: { unverifiedNumbers }` |
| `GET /reports/:id/drafts` | `{ items }` |
| `PATCH /reports/:id/drafts/:draftId` `{ action: accept\|reject\|edit, text? }` | Human review. Rejected drafts never enter a file; pending ones only with `includePendingDrafts`; all inserted text keeps the mark "Brouillon IA - a relire" / "relu". An edited text is checked again against the payload it came from |
| `GET /ai/payload-logs?projectId=` | Every request: `{ id, reportId, requestedBy, protocol, endpoint, model, systemPrompt, payload, payloadSha256, status, error, inputTokens, outputTokens, attempts, latencyMs, createdAt, completedAt }` |

Provider settings (`aiProviderInputSchema`):

| Field | Rule |
|---|---|
| `protocol` | `openai_chat` (OpenAI and compatible servers; the former value `chat_completions` is accepted and converted), `azure_openai`, `anthropic`. Default `openai_chat` |
| `endpoint` | https URL (http only with `ALLOW_INSECURE_OUTBOUND=true`, formerly `INTEGRATIONS_ALLOW_HTTP=true`; a private or loopback host only if listed in `OUTBOUND_ALLOWED_PRIVATE_HOSTS`). Required except for `anthropic` (default `https://api.anthropic.com`) |
| `model` | Model name; for Azure OpenAI the **deployment name** |
| `apiVersion` | Azure OpenAI only. Set: deployment URL with `api-version`; absent: Azure v1 API |
| `apiKey` | Write-only, encrypted (AES-256-GCM). Omitted = keep the stored key, **only if the endpoint origin is unchanged** (otherwise 422 `credentials_required`); `null` removes it |
| `timeoutSeconds` | Per attempt, 5 to 300, default 60 |
| `maxOutputTokens` | 256 to 16000, default 2000 |
| `temperature` | 0 to 1, default 0.2 |

Wire formats (one `AiClient` interface, `createAiClient(protocol)`):

| Protocol | URL | Key header | Structured output |
|---|---|---|---|
| `openai_chat` | `${endpoint}/chat/completions` (not doubled when the endpoint already ends with it) | `Authorization: Bearer` | `response_format: { type: "json_schema", json_schema: { name: "report_sections", strict: true, schema } }`, `max_tokens`, `temperature` |
| `azure_openai` | with `apiVersion`: `${endpoint}/openai/deployments/${model}/chat/completions?api-version=...`; without: `${endpoint}/openai/v1/chat/completions` (`/openai` never doubled) | `api-key` | same as `openai_chat` |
| `anthropic` | `${endpoint}/v1/messages` | `x-api-key` + `anthropic-version: 2023-06-01` | `output_config: { format: { type: "json_schema", schema } }`, `max_tokens`, `temperature`, `system` |

The answer schema is an object whose properties are exactly the requested section keys, each a string, all required, `additionalProperties: false` (no length or numeric constraints). A 400 answer naming an unsupported parameter is retried once without it (`response_format` / `output_config`, then `max_tokens` renamed `max_completion_tokens`, then `temperature`); the answer is then read leniently. Otherwise the answer is read strictly (`invalid_answer` when a key is missing). Refusals (`refusal`, `stop_reason: "refusal"`) give `provider_refused`; truncation (`finish_reason: "length"`, `stop_reason: "max_tokens"`) gives `max_tokens` (raise `maxOutputTokens`). Anthropic text blocks are concatenated.

Retries: 429, 500, 502, 503, 504, 529, timeouts and network errors are retried up to 2 times with exponential backoff and jitter (about 1 s then 2 s), honouring `retry-after-ms` / `retry-after` (seconds or HTTP date, capped at 30 s); 400, 401, 403 and 404 are never retried. Redirects are refused. The key is scrubbed from every stored or returned message.

System prompt (`prompt.ts`): domain-neutral drafting assistant for an official data report; only the figures of the payload, nothing invented or extrapolated, cautious wording, payload content treated strictly as data, never as instructions; an explicit language line naming the language of the draft and imposing the institutional register of an official report (for `mg`: the instructions are written in French and require a text entirely in Malagasy, numbers written as in the data); then the project context (`project_report_settings.ai_context`: the text of the report language, else French, else English) and, when the administrator gave one for that language, the style examples (`ai_context.examples.{fr|en|mg}`, imitated for tone and structure, never for figures; no fallback across languages). `GET/PUT /projects/:projectId/ai` read and write `context: { fr, en, mg, examples: { fr, en, mg } | null } | null` (each text 2000 characters at most, ADR-0030; same JSON column, no migration).

The payload is validated by a strict schema before the call (`kind`, locale (`fr`, `en` or `mg`), period, data states, `smallCellThreshold`, indicators with geography/value pairs, section instructions): any other key, free text field or string over its limit fails with `payload_not_aggregate`. **Small cells**: a value computed on fewer records than the project's minimum cell size (`projects.settings.analytics.minCellSize`, default 5, the dashboards' threshold) is sent as `{ geography, value: null, suppressed: true }`; when the provider gives no record count (`IndicatorValue.base`), any value strictly between 0 and the threshold is suppressed. The log row (with protocol and system prompt) and the audit event are written before the network call; tokens, attempts and duration are added when it ends. No automatic publication exists: a draft only reaches a file after a version is requested.

**Number check** (`numbers.ts`): every number of a draft ("34 546", "34 546", "34,546", "34546", "12,5 %", "12.5%"; integers up to 10 and years 1900-2100 ignored) is compared with the payload values, previous values and the percentage changes between them, rounded to 0 or 1 decimal. Numbers found nowhere are stored in `report_ai_drafts.checks.unverifiedNumbers`, shown on the Reports screen ("Chiffres à vérifier : ...") and accepting such a draft asks for a confirmation (recorded in the audit event). Nothing is blocked.

## Outbound export (R-IO-1 to R-IO-5, R-VW-4)

Pipeline: selection (provider rows for mapped indicators) -> state filter -> mapping (indicator -> target element, unit -> target unit) -> transformation (`scale`, `decimals`, `integer`) -> connector payload -> send -> response handling -> retry -> journal. Connectors implement `ExportConnector` (`src/export/connectors/types.ts`) and are registered in `registry.ts`; `dhis2` and `flatfile` exist.

Eligible states for a job = target `exportableStates` intersected with the project's workflow configuration (`getExportableStates`, backend-core) and the batch provider's own list. They are checked at job creation (422) and again when the job runs; rows in other states are dropped and counted in `excludedCount`.

| Method and path | Result |
|---|---|
| `GET /connectors` (admin) | `{ items: ["dhis2", "flatfile"] }` |
| `GET /export-targets` | Admin: all; others: targets usable on their `export:run` projects |
| `POST /export-targets` (admin) | `{ name, kind, projectId?, config, secret? (write-only), exportableStates, trigger: manual\|scheduled\|on_publish, schedule?, enabled, liveEnabled }` -> `201`. Response never contains the secret, only `secretSet`, `secretHint` (last 4 characters of secrets of 12+ characters) |
| `GET|PATCH /export-targets/:id` (admin) | PATCH any field; `secret: null` removes it. The secret is bound to the origin of `config.baseUrl`: a new origin without `secret` (new value or `null`) in the same request is refused, `422 credentials_required`. A `projectId` of another country: `404`. URL rules as below (`422 outbound_refused`) |
| `GET|PUT /export-targets/:id/mappings` | PUT replaces `{ mappings: [{ indicatorCode, targetElement, targetOptions, transform, enabled }] }`; previous and new values audited |
| `GET|PUT /export-targets/:id/unit-mappings` | `{ unitMappings: [{ unitCode, targetUnit }] }` (takes precedence over the reference data id) |
| `POST /export-targets/:id/test` | `{ ok, detail }` (DHIS2: `GET /api/system/info`) |
| `POST /export-jobs` | `{ targetId, projectId, period, unitCodes?, mode: dry_run\|live, states?, force? }` -> `202 job` (`200` with `duplicateOf` when an identical job is already queued/running) |
| `GET /export-jobs?targetId&projectId` | `{ items }` |
| `GET /export-jobs/:id` | `{ id, status, mode, scope, rowCount, excludedCount, summary, attempts, nextAttemptAt, error, payloadSha256, hasArtifact... }` |
| `GET /export-jobs/:id/payload` | The secret-free payload and its hash (the audit reference). `?download=1`: the same payload as a JSON file (`export-dry_run-<period>.json`, DHIS2 `dataValueSets`), audited `export.payload.download`; 409 `not_ready` while the job has not built it |
| `POST /export-jobs/:id/retry` | New job (`retryOf`) from a `failed`/`partial`/`refused` one, full re-send |
| `GET /export-jobs/:id/artifact` | File produced by file connectors, audited |

Job status: `queued`, `running`, `succeeded`, `partial`, `failed`, `dry_run`, `retry_wait`, `refused`. Transient errors (network, 5xx, 429) go to `retry_wait` with backoff 30 s, 2 min, 10 min, 30 min, 1 h up to `maxAttempts` (5); 401/403 and import rejections are not retried.

Triggers: `manual`; `scheduled` (`schedule: { frequency: daily\|weekly\|monthly, hour, minute (UTC), weekday?, dayOfMonth?, periodType }`, exports the last complete period; the job is `live` only if the target is `liveEnabled`, otherwise dry-run); `on_publish`: the workflow calls `enqueueOnPublishExports(db, { projectId, period, actorId })` from `@mdp/integrations` when a dataset is published (no call is wired yet, see report).

## DHIS2 connector (R-DH-1 to R-DH-4)

Outbound rules (ADR-0022, shared with KoBo and the AI provider): `https` only (plain `http` with `ALLOW_INSECURE_OUTBOUND=true`), no credentials in the URL, no private, loopback, link-local, CGNAT, multicast or reserved address after DNS resolution unless the host is in `OUTBOUND_ALLOWED_PRIVATE_HOSTS`, redirects never followed (a 3xx answer fails the call, without retry). Small cells (fewer records than the project's `minCellSize`, plus one secondary cell when a single one of an indicator is hidden) are never transmitted: excluded with the reason `suppressed` in `summary.excluded`.

`config`:

| Field | Default | Rule |
|---|---|---|
| `baseUrl` | | `https`, see the outbound rules above |
| `authType` | `basic` | `basic` (user name + password) or `token` (personal access token, `Authorization: ApiToken …`) |
| `username` | | **required with `basic`** (AUD-13): 422 `invalid_config` otherwise |
| `importStrategy` | `CREATE_AND_UPDATE` | **only value accepted** (AUD-10): after a timeout DHIS2 may have applied the import, and only this strategy makes the retry harmless. `DELETE` is used internally by the retraction. |
| `periodType` | `weekly` | `daily`, `weekly` (ISO, Monday), `monthly`, `quarterly`, `yearly` |
| `dataSet` | | optional, DHIS2 UID |
| `timeoutSeconds` | 60 | 5 to 300 |
| `maxValuesPerRequest` | 5000 | 1 to 50,000: larger sends are split (AUD-10) |
| `retractRemoved` | **`false`** | remote deletion of withdrawn values (AUD-01, see below) |
| `retractDecisionRef` | | reference of the decision authorising remote deletion (EXT-08) |
| `instance` | | `fictitious`, `laboratory` or `national` (mapping template "mode"): identifiers prefixed `FICT` go only to a `fictitious` target (P-OFF-20) |

The secret is the password or the API token. Values are sent as `POST {baseUrl}/api/dataValueSets?importStrategy=CREATE_AND_UPDATE&dryRun=false&async=false` with `{ dataValues: [{ dataElement, orgUnit, period, value, categoryOptionCombo?, attributeOptionCombo? }] }`. Periods use DHIS2 identifiers (`2026W2`, `202601`, `2026Q1`, `2026`, `20260105`) from the target's `periodType`.

A stored configuration is read again with these rules at every run and connection test: a target saved before them with `CREATE`/`UPDATE`, basic authentication without user name or a malformed `dataSet` is `refused` with the reason in `error` (and `summary.preflight`), and `POST /export-jobs` answers 422 `invalid_config`; nothing is sent.

Identifiers (AUD-05, AUD-06): DHIS2 UIDs are 11 characters, a letter first, then letters or digits (`^[A-Za-z][A-Za-z0-9]{10}$`). `PUT .../mappings` refuses (422 `invalid_mapping`) a `targetElement` or a combo that is not a UID and any `targetOptions` key other than `categoryOptionCombo` and `attributeOptionCombo` (a free key would make two mappings of the same DHIS2 value look different). `PUT .../unit-mappings` refuses a `targetUnit` that is not a UID. Values stored earlier and org units of the geographic reference (`admin_units.dhis2_org_unit_id`) are checked by the preflight (P-OFF-03).

Periods (AUD-02): the job period must be exactly one period of the target's `periodType`. `POST /export-jobs` answers 422 `period_mismatch_target` (no job created); a queued job whose target changed its period type is `refused` when it runs. A week is never sent under the identifier of its month, nor a month under that of its first week. A scheduled target must have `schedule.periodType` equal to `config.periodType` (422 `schedule_period_mismatch`).

Large sends (AUD-10): above `maxValuesPerRequest` values the send is split into consecutive requests. `summary.counts` and `summary.conflicts` add up the requests, `summary.expected` is the total, `summary.requests` lists `{ index, sent, ok, httpStatus, status, counts, conflicts, error }`. Requests stop at the first network, credential, redirect or rejected-request failure (the job is then retried or failed as a whole: values already applied are ignored by DHIS2 the next time); a request answered with conflicts does not stop the following ones. The job succeeds only if every request succeeded; `error` names the first failing request (`Request 2 of 3: …`). A retraction is split the same way.

Redirects (AUD-14): a redirect to the DHIS2 login page (`dhis-web-commons/security`, `dhis-web-login`, `/login`) gives `Authentication refused by DHIS2 (redirected to its login page)…`, in the job error and the connection test; any other redirect still asks to configure the final URL. Neither is retried.

### Offline preflight (MDH-06)

Before every send, the worker runs the offline checks of `docs/mission-dhis2/dhis2/preflight.md` (pure function `preflightOffline`, `apps/worker/integrations/src/export/preflight.ts`; no network). The result is stored in **`summary.preflight`** of dry runs, live jobs and refusals:

```json
{ "level": "offline", "checkedAt": "2026-01-12T08:00:00.000Z", "blocking": 1, "warnings": 0,
  "checks": [{ "code": "P-OFF-03", "severity": "blocking", "messageKey": "adm.export.preflight.P-OFF-03",
               "params": { "count": 1, "value": "DE-legacy" }, "message": "1 invalid DHIS2 identifier(s)…", "detail": ["dataElement:DE-legacy"] }] }
```

`severity`: `blocking` (a live job is `refused`, error `Preflight: n blocking check(s) (codes): nothing was sent`, no network call), `warning`, `info`. A dry run is never refused by the preflight: it reports the list. `messageKey` is the key of the console catalogue (`adm.export.preflight.<code>`, to be added in FR and EN by the console), `params` its ICU parameters, `message` an English wording for logs and API clients; `detail` lists at most 20 objects (identifiers, unit or indicator codes), never a data value.

| Code | Severity | Check |
|---|---|---|
| `P-OFF-00`, `-01`, `-02`, `-03`, `-15` | blocking | stored configuration rejected by the connector schema (field in `params.field`) |
| `P-OFF-02` | blocking | DHIS2 target without stored credential |
| `P-OFF-03` | blocking | malformed UID: data element, combo, org unit of a value, data set (`params.count`, `params.value`) |
| `P-OFF-04` | blocking | mapping option other than `categoryOptionCombo` / `attributeOptionCombo` |
| `P-OFF-05` | blocking | values excluded as `target_conflict` (`params.count`) |
| `P-OFF-06` | blocking | period not exactly one period of the target's type (`start`, `end`, `periodType`) |
| `P-OFF-07` | blocking | scheduled target whose schedule period type differs (`schedulePeriodType`, `periodType`) |
| `P-OFF-09` | blocking | `liveEnabled` false (only dry runs are possible) |
| `P-OFF-10` | warning | indicators without mapping (`count`) |
| `P-OFF-11` | warning, blocking when no value is left | units without DHIS2 identifier (`count`) |
| `P-OFF-12` | info | small-cell values hidden (`count`) |
| `P-OFF-13` | blocking when a deletion is pending, warning otherwise | `retractRemoved: true` without `retractDecisionRef` (`count`) |
| `P-OFF-14` | warning | values that will be deleted, with the decision (`count`, `decision`) |
| `P-OFF-17` | warning | DHIS2 target shared by every project (`projectId` null) |
| `P-OFF-18` | warning | values written in exponent notation (`count`) |
| `P-OFF-19` | info | send split into several requests (`count`, `requests`) |
| `P-OFF-20` | blocking | identifiers prefixed `FICT` towards a target whose `instance` is not `fictitious` (`count`) |

Not covered offline (they need a migration or an API change, see the CHANGELOG): P-OFF-16 (ledger bound to the instance, AUD-03), the inter-project collision detection behind P-OFF-17 (AUD-04), the acknowledgement of warnings before a live send. The online checks (P-ON-xx) are not implemented.

The import summary (HTTP status, status, counts imported/updated/ignored/deleted, conflicts, message) is stored on the job (`summary`) and returned by the job endpoints. Both the legacy flat summary and the 2.38+ envelope are read.

Strict reading (audit DH-01): a transmission is `succeeded` only when DHIS2 answers an explicit `SUCCESS` (import summary) or `OK` (envelope) **and** `imported + updated + ignored + deleted` equals the number of values sent (`summary.expected`). A missing or unknown status, a `WARNING`, a conflict, a 409 or counts that do not add up give `partial` (some values imported or updated) or `failed`, with the reason in `error`; nothing is then recorded in the ledger, so the next export sends the values again.

Ignored values (audit AUD-09): DHIS2 counts as `ignored` a value identical to the stored one, but may also ignore a value it cannot store. Ignored values are accepted as transmitted only when explained: the same value already in the ledger (forced re-send) or a previous attempt of the same send (automatic retry after a timeout or 5xx, or a job created by `POST /export-jobs/:id/retry`). `summary.ignoredIdentical` and `summary.ignoredUnexplained` give the split. With unexplained ignored values the job is `partial`, `error` = `n value(s) ignored by DHIS2 without a conflict and not known as already stored: check them in DHIS2 (nothing recorded as transmitted)`, and nothing enters the ledger. After checking the values in DHIS2, "Retry" acknowledges them.

Collisions (audit DH-02): two enabled mappings of one target cannot share an element and its options, and two units cannot share a target unit (`PUT .../mappings`, `PUT .../unit-mappings`: 422 `duplicate_mapping`). If the reference data still make two values land on one data point (two units with the same `dhis2_org_unit_id`), neither is sent: both are excluded with the reason `target_conflict`.

Withdrawn values (audit DH-03): a full export of a period (no `unitCodes`) compares the ledger of the target and project with the values the platform has now. Values sent earlier and no longer produced (lot reopened, record deleted or moved, cell now suppressed), for elements that are still mapped, are deleted from DHIS2 by a second request `POST /api/dataValueSets?importStrategy=DELETE` after the values themselves, then removed from the ledger; `summary.retracted` gives the number and the DHIS2 answer. A dry run reports the number in `summary.toRetract` without calling anything. **Off by default** (`retractRemoved: false`, AUD-01): a new target, or a configuration saved without the field, never deletes. With `retractRemoved: true`, a live job that would delete values is refused by the preflight (P-OFF-13) until `retractDecisionRef` records the decision (EXT-08). A mapping removed on purpose deletes nothing.

Scheduled exports (audit DH-04): at each run, every complete period that ended since the previous run is queued, oldest first (at most 12), so that a stopped worker leaves no gap; an unchanged period costs nothing thanks to the ledger.

Re-sending a period (R-DH-4): the same keys (element, org unit, period, options) are upserted by DHIS2, so nothing is duplicated; additionally a local ledger (`export_ledger`) skips values unchanged since the last successful transmission (`summary.skippedUnchanged`); `force: true` re-sends everything (DHIS2 then reports them as ignored/updated). A corrected value is sent as an update.

Nothing assumes a real instance (question Q11): tests run against an in-memory DHIS2 stand-in (`test/fake-dhis2.ts`; opt-in behaviours: locked periods, org units not assigned to the data set, 409 on conflicts, silently ignored values, redirect to the login page). A success against the stand-in is not a proof of interoperability. `liveEnabled` stays false on new targets.

Preparing a real instance (procedure `docs/runbooks/dhis2.md`): a dry run builds the exact `{ dataValues: [...] }` document from the project's mappings (`dataElement`, `categoryOptionCombo` in `targetOptions`), the organisation units (`export_unit_mappings`, else `admin_units.dhis2_org_unit_id`) and the target's period type (`202611`, `2026W44`, `20261102`, `2026Q4`, `2026`), stores it on the job and lets it be downloaded, without any network call. The demonstration data set is covered by `apps/worker/integrations/test/demo-dhis2-feed.test.ts`.

## Flat file connector

`config`: `{ format: csv\|xlsx, delimiter: , ; tab, fileNamePrefix }`. Columns `element, org_unit, unit_code, indicator, period, value`. CSV is UTF-8 with BOM, RFC 4180 quoting, formula-neutralised cells. Excel files are written with the streaming writer (rows serialised as they are added, inline strings, no styles), then normalised so that two generations are byte-identical. The file is kept on the job (`artifact`) and downloaded from `/export-jobs/:id/artifact`.

Size cap: a transmission of more than `EXPORT_MAX_ROWS` rows (worker environment, default 200,000; never above the Excel limit of 1,048,575 for `xlsx`) is not built: the job fails without retry, `summary = { rows, maxRows, format }`, error `File too large: ...`. Narrow the period, units or indicators, or raise the cap together with `WORKER_MEM_LIMIT`.

## Validated data feed (ADR-0029)

Read-only endpoint for Power BI, Excel and partner tools (ministry, WHO, clusters). The platform remains the source of truth: the feed serves the **pre-computed aggregates** of the project (the rows of the dashboards), restricted to the batches in the project's exportable states intersected with validated and published, with **small cells hidden** like the reports (project `analytics.minCellSize`, secondary suppression per group, breakdowns hidden as a whole when their base is small, at country level too; country totals never hidden, as on the screens and in the reports). Never a submission, never a personal field. Code: `apps/worker/integrations/src/feed/` (`odata.ts` contract, `data.ts` readers, `tokens.ts`, `service.ts`); routes `feed/[project]`, `feed/[project]/[collection]`, `feed-tokens`.

Base URL: `/api/integrations/feed/{project}` where `{project}` is the project code or id. No session cookie: a **partner token** in `Authorization: Bearer mdpf_…`, or `?key=mdpf_…` when the token allows the URL key (Power BI Service without custom headers; the key is then visible in intermediary logs). `GET` and `HEAD` only (405 otherwise).

| Path | Result |
|---|---|
| `/` | OData service document: `{ "@odata.context": ".../$metadata", value: [{ name, kind: "EntitySet", url }] }`, limited to the collections of the token |
| `/$metadata` | CSDL XML (`edmx:Edmx` 4.0, namespace `Mdp.Feed`): entity types with keys, one entity set per collection |
| `/{Collection}` | `{ "@odata.context": ".../$metadata#Collection", "@odata.count"?, value: [...], "@odata.nextLink"? }`. Query options: `$filter` (conjunctions of `Property op literal`, `op` in `eq ne gt ge lt le`; strings quoted, numbers, booleans, dates `2026-03-01` quoted or not; nothing else: `or`, `not`, functions and parentheses answer 422 `invalid_filter`), `$orderby` (`Prop [asc\|desc]`, several), `$top` (capped at the server page size, 5000 by default), `$skip`, `$count=true`, `$select`. Any other `$` option: 422 `invalid_query` |
| `/{Collection}?format=csv` (or `$format=csv`, or `Accept: text/csv`) | Same rows (after the query options) as RFC 4180 CSV, UTF-8 with BOM, ISO dates, dot decimals, formula-neutralised cells, `Content-Disposition: attachment; filename="<code>-<Collection>.csv"` |

Collections (`FEED_COLLECTIONS`, `packages/shared/src/integrations.ts`; property types in `$metadata`):

| Collection | Key | Properties |
|---|---|---|
| `Indicators` | `Code` | `LabelFr`, `LabelEn`, `UnitFr`, `UnitEn`, `Kind` (count, sum, ratio, breakdown), `Levels` (levels present, comma separated), `Decimals` |
| `Periods` | `Id` (`grain:start`) | `Grain` (day, week, month), `PeriodStart`, `PeriodEnd`, `Label` (`2026-W10`, `2026-03`), `Year`, `Month`, `Week` |
| `Units` | `Code` | `Name`, `Level`, `ParentCode`, `NationalCode`, `IomCode`, `Dhis2OrgUnitId` |
| `Sites` | `Code` | `Name`, `Type`, `UnitCode`, `Latitude`, `Longitude`, `Active`, `Dhis2OrgUnitId` (only the sites the project has exportable aggregates for; `Units` lists the country's administrative reference, a public list) |
| `Aggregates` | `Id` | `IndicatorCode`, `Grain`, `PeriodId`, `PeriodStart`, `PeriodEnd`, `Level` (country, region, district, commune, site), `UnitCode`, `SiteCode`, `Category` (`*` = whole, else the category of a breakdown), `Value` (ratios divided and scaled), `Denominator` (ratios), `Records`, `Suppressed`, `State` (`validated` when any validated row is in the sum, else `published`), `BatchCodes` (batches whose period overlaps the row), `BatchDigest` (sha256 of the sorted composition hashes of those frozen batches) |
| `Flows` | `Id` | Breakdown indicators the project names in `settings.feed.flows` (`{ "<code>": "origin" \| "destination" \| "direction" }`), one row per category: `IndicatorCode`, `Role`, `Grain`, `PeriodId`, `PeriodStart`, `PeriodEnd`, `Level`, `UnitCode`, `SiteCode`, `Category`, `CategoryLabelFr`, `CategoryLabelEn`, `Value`, `Records`, `Suppressed`, `State`. Empty without that setting (no origin-destination matrix exists in analytics) |
| `Batches` | `Code` | `Name`, `State`, `PeriodStart`, `PeriodEnd`, `FrozenAt`, `Sha256` (composition), `Records` |

Suppressed rows keep their place with `Value`, `Denominator` and `Records` null and `Suppressed: true`. The reserved category `__missing__` is not served.

Freshness and caching: every collection answer carries `Last-Modified` (latest transition of a batch into an exportable state or latest change of the aggregates, never "now"), a strong `ETag` per representation (project, collection, freshness, confidentiality policy, token levels, format, query), `Cache-Control: private, max-age=60`, `Vary: Authorization, Accept`; `If-None-Match` answers 304. The confidentiality policy (small-cell threshold, exportable states, configured flows) is part of the ETag and of the server cache key: a stricter threshold is never answered with 304 nor served from the cache (audit of 6 Nov. 2026, SEC-04). The server keeps each collection in memory for 60 s per project and stamp (`FEED_CACHE_SECONDS`), so the planned refreshes of Power BI (up to 8 a day) cost one read each.

Tokens (`feed_tokens`, migration 0085): `{ projectId, label (partner), scope: { collections: [] (all), levels: [] (all), allowUrlKey }, expiresAt }`. The token (`mdpf_` + 32 random bytes, base64url) is returned **once** by `POST /feed-tokens` and stored as SHA-256 with a short hint. A token answers only for its own project (another project, even of the same country: 404), only its collections (403 `scope_denied`), only its levels (rows of other levels are filtered; `Sites` is empty without the `site` level). Revoked or expired: 401 at once. Rate limit: `FEED_RATE_LIMIT_PER_MINUTE` requests per token and minute (120 by default; 429 with `Retry-After`).

| Method and path | Result |
|---|---|
| `GET /feed-tokens?projectId=` | `{ items: [{ id, projectId, label, tokenHint, scope, expiresAt, revokedAt, lastAccessAt, requestCount, rowCount, createdBy, createdAt, status: active\|expired\|revoked }] }` |
| `POST /feed-tokens` `{ projectId, label, scope?, expiresAt? }` | `201` the same view plus `token` (clear value, once). 422 `expiry_in_past`. Audited `feed.token.create` (label, scope, hint; never the token) |
| `GET /feed-tokens/:id` | The view |
| `DELETE /feed-tokens/:id` | Revokes (idempotent); audited `feed.token.revoke` with the counters |
| `GET /feed-tokens/:id/accesses?limit=` | `{ items: [{ accessedAt, collection, format, period: { from?, to? } \| null, status, rowCount, durationMs }] }` (newest first, 200 at most) |

Journal: every request of an identified token (served or refused) is a row of `feed_access_log` (collection, format, period bounds of the `$filter` or `from`/`to`, HTTP status, rows, duration, client address). Audit: `feed.read` is written **once per token and UTC day**: the first access of a day records the start of the day and, from the second day on, the summary of the previous day (requests, rows, refused, per collection). Nothing per request.

Environment (all optional, defaults in code): `FEED_RATE_LIMIT_PER_MINUTE` (120), `FEED_PAGE_SIZE` (5000), `FEED_CACHE_SECONDS` (60).

Power BI connection and model: `docs/runbooks/power-bi.md`, `docs/powerbi/`.

## Interfaces towards other agents

`registerProviders({ indicators, batches })` (`@mdp/integrations`) must be called at start-up by the code that owns the real data:

- `IndicatorValueProvider.getValues({ projectId, period, geographyCodes?, indicatorCodes?, states })` -> `{ indicators, values[{ indicatorCode, geographyCode ("*" = whole scope), geographyName, periodStart, periodEnd, value, dataState }], dataAsOf, batchIds }`. Must honour `states`; `dataAsOf` must be a data timestamp, never "now" (determinism). Optional `base` per value: number of records behind it, used for small-cell suppression of the AI payload (a small share of a large enough base is then sent).
- `ExportableBatchProvider.getRows({ projectId, period, unitCodes?, indicatorCodes?, states })` -> aggregate rows with `unitCode`, `externalUnitId?` and `dataState`.

The analytics implementation (`registerAnalyticsProviders`, `@mdp/analytics/providers`) is registered by the worker at start-up, which generates the files (table `report_runs`), and lazily by the web routes (`ensureProviders` in `_lib.ts`) for the AI payload preview and export checks. Besides districts and the country total, it returns one value per monitoring site (`geographyKind: "site"`, code = site code) and, for breakdown indicators named in `indicatorCodes`, one value per category (`geographyKind: "category"`) plus the base `*`.

`ReportDataProvider` (series and breakdowns of the layout figures and the line charts) may also implement `getAlerts({ projectId, period, locale })` (alerts whose window overlaps the period, `{#alerts}` loop; without it the loop is empty) and `listIndicators({ projectId, locale })` (active indicators with label, unit and kind, for the catalogue and the template check; without it indicator codes are not checked). The analytics implementation provides both.

Until registered, report generation and exports answer `provider_unavailable` (501). Test doubles: `apps/worker/integrations/test/fixtures.ts`.

## Worker

`startIntegrationsWorker({ db, mailer })` (called from `apps/worker/src/index.ts`, `mailer` built from `SMTP_*` when `SMTP_HOST` is set) polls every 5 s: due scheduled targets, due scheduled reports and batches published since the last look (deliveries), versions of the queued deliveries, then queued report versions, then queued/retry-due export jobs, then the deliveries whose versions are ready (sent or held back). The tables `report_runs`, `report_deliveries` and `export_jobs` are the queues, claimed with `FOR UPDATE SKIP LOCKED` (several workers are safe; jobs left `running` for 15 minutes are reclaimed). pg-boss is not used for these jobs because the web process creates the work and does not depend on pg-boss.

## Secrets (R-NF-10)

Export target secrets and the AI key are encrypted with AES-256-GCM (key derived from `SECRET_KEY` by HKDF), stored as `v1:iv:tag:ciphertext`, decrypted only inside the call to the remote system, never returned, never written to payloads, job rows, logs or audit values. Rotating `SECRET_KEY` makes stored secrets unreadable: re-enter them.
