# API Integrations: reports, AI narrative, outbound export, DHIS2, flat files

Owner: `backend-integrations`. Requirements: R-RP-1 to R-RP-8, R-IO-1 to R-IO-5, R-DH-1 to R-DH-4, R-VW-4, R-NF-10.
Conventions (session cookie, CSRF, error format, `x-request-id`) are those of `docs/api/users.md`. Base path `/api/integrations`.
Code: services in `apps/worker/integrations/src` (package `@mdp/integrations`), routes in `apps/web/app/api/(integrations)/integrations/`, zod schemas in `packages/shared/src/integrations.ts`, tables in `packages/db/src/schema-integrations.ts` (migrations `0060`, `0061`).

## Errors specific to this area

Same envelope as core; the `code` is specific, the HTTP status comes from the core class.

| HTTP | `code` | Meaning |
|---|---|---|
| 422 | `state_not_exportable` | Requested data states are outside the target's exportable list (`details.refused`, `details.exportable`) (R-VW-4) |
| 409 | `live_disabled` | Live transmission not enabled on the target (set `liveEnabled` once the instance is validated); dry-run still works |
| 409 | `target_disabled`, `template_inactive`, `not_retryable`, `not_ready` | State conflicts |
| 422 | `invalid_template`, `unsupported_format`, `render_failed`, `invalid_config`, `duplicate_mapping`, `schedule_required`, `unknown_connector`, `unknown_section`, `no_narrative_section`, `payload_not_aggregate`, `wrong_project` | Invalid input |
| 409 | `ai_disabled`, `ai_not_configured` | AI not enabled for the project / no provider configured |
| 500 | `ai_provider_error` | Provider did not answer or answered nothing usable; the report is untouched and can be generated without narration. (The core error union has no 502.) |
| 501 | `provider_unavailable` | The indicator-values or exportable-batches provider is not registered yet |

## Permissions

| Operation | Required |
|---|---|
| Templates upload / edit / download file, AI provider, enable AI for a project, connectors and export targets (create, edit, mappings, test) | `settings:manage` or `connector:manage` (administrator) |
| Create report, generate a version, AI payload preview, AI draft, review draft | `report:draft` on the project |
| Read reports, versions, sections, drafts; download a version | `project:read` / `data:read` on the project |
| Create export job (dry run or live), list/read jobs, payload, retry, artifact | `export:run` on the project |

Every write goes through `recordAudit` in the same transaction. Actions: `report_template.upload|update`, `report.create`, `report.generate.request|complete|failed`, `report.download`, `ai.provider.update`, `ai.project.toggle`, `ai.payload.send`, `ai.draft.accept|reject|edit`, `export_target.create|update|test`, `export_mapping.replace`, `export_unit_mapping.replace`, `export.dry_run.request`, `export.job.request|complete|retry_scheduled`, `export.artifact.download`. Job completion events carry target, mode, outcome, attempt, `payloadSha256` and row count (R-IO-3). Secrets never appear in audit values.

## Reports (R-RP-1 to R-RP-8)

Placeholders are single-brace flat names, identical in DOCX and XLSX templates:

| Placeholder | Meaning |
|---|---|
| `{ind.CODE}` / `{ind.CODE.raw}` | Formatted value / raw number of indicator CODE for the whole scope (geography `*` of the provider) |
| `{ind.CODE@GEO}`, `{ind.CODE.label}`, `{ind.CODE.unit}` | Value for one geography, label, unit |
| `{#by_geo.CODE}...{/by_geo.CODE}` | Loop over geographies; inside `{geo_code} {geo_name} {value} {value_raw} {state}` |
| `{#by_site.CODE}...{/by_site.CODE}`, `{#by_cat.CODE}...{/by_cat.CODE}` | Same loop over monitoring sites, or over the categories of a breakdown indicator (largest first). Inside: `{geo_code} {geo_name} {value} {value_raw} {state} {share}` (`share`: percentage of the base `*`, one decimal) |
| `{#site_table}...{/site_table}` | One row per monitoring site holding every indicator: inside `{geo_code} {geo_name} {ind.CODE} {ind.CODE.raw}` |
| `{#series.CODE}...{/series.CODE}` | Loop over period slices; inside `{period_start} {period_end} {value} {value_raw}` |
| `{project.name} {project.code} {period.label} {period.start} {period.end} {geography.label} {report.title} {report.version} {data.states} {data.as_of} {data.notice}` | Metadata. `data.notice` is non-empty when non-exportable states are included |
| `{ai.KEY}` | AI draft for section KEY, always prefixed with a draft mark |

XLSX: a row containing `{by_geo.CODE[].field}` (or `by_site`, `by_cat`, `series`, `site_table[].ind.CODE.raw`) is repeated once per element; a cell holding only a `.raw`/`value_raw` tag receives a number.

Generation is done by the application only (docxtemplater core, MIT; exceljs). Archives are rewritten canonically (sorted entries, fixed dates, no clock), so two generations with the same template, parameters and data are byte-identical (tested). Only the version number and `data.as_of` come from stored state. A language model never writes the file.

| Method and path | Result |
|---|---|
| `GET /report-templates?projectId=` | `{ items: Template[] }` (active only with `projectId`; admin without it sees all, `includeInactive`) |
| `POST /report-templates` multipart `file` (.docx/.xlsx, 10 MB max), `name?` | `201 Template`. Same name = next version, older versions stay usable. Malformed placeholders: 422 `invalid_template` |
| `GET|PATCH /report-templates/:id`, `GET /report-templates/:id/file` | Template `{ id, name, format, version, sha256, sizeBytes, placeholders: [{ name, kind }], active, createdAt }`; PATCH `{ name?, active? }`; file download (admin) |
| `GET /report-settings?projectId=` | `{ templates, ai: { provider: { endpoint, model, credentialsSet } \| null, enabledForProject } }` |
| `GET /reports?projectId=`, `POST /reports` | `POST { projectId, templateId, title, parameters }` -> `201 Report` |
| `GET /reports/:id` | Report with `versions[]` |
| `GET /report-templates?projectId=` (Reports screen) | Same list, but `placeholders` come as `[{ key, title, kind: generated\|template\|manual }]` (values and loops are `generated`, `ai.*` fields `manual`; labels, units and raw variants are left out) |
| `GET /reports/:id/sections` | `{ items: [{ id, title, kind: generated\|ai_draft\|unknown, placeholder }] }` derived from the template |
| `POST /reports/:id/versions` `{ parameters?, includePendingDrafts? }` | `202` version `queued`; the worker generates it. Poll `GET /reports/:id/versions` |
| `GET /reports/:id/versions` | `{ items: Version[] }`: `{ id, versionNo, status, parameters, dataState: { states, provisional, dataAsOf, batchIds, valueCount, valuesSha256 }, templateId, templateSha256, fileName, fileSha256, fileSize, warnings, aiDraftIds, requestedBy, createdAt, finishedAt, error }` (R-RP-8) |
| `GET /reports/:id/versions/:versionId/file` | DOCX/XLSX download, audited |
| `POST|GET /reports/:id/runs` | Aliases of `versions` in the shape of the Reports screen: `{ id, reportId, versionNo, status, createdAt, author, parameters (+ templateName), provisionalShare (null), dataState, files: [{ format, name }], error }` |
| `GET /report-runs/:versionId/download?format=` | Same file, found by the version id alone; `format` must match the file (404 otherwise); audited |

`parameters`: `{ period: { start, end, label, type }, geographyCodes?, indicatorCodes?, states (default validated, published), locale (fr|en) }`. Any state outside validated/published marks the version provisional.

Sections (`GET /reports/:id/sections`) are returned as `{ id, key, title, kind: generated\|template\|manual, placeholder, hasData, aiDraftStatus }`.

When `indicatorCodes` is not given, a version fetches the indicators its template refers to (`ind.*`, `by_geo.*`, `by_site.*`, `by_cat.*`, `series.*`), which is how breakdown indicators (categories) reach a report.

Not provided: charts as images in DOCX (docxtemplater image support is a paid module; see report to the coordinator), HTML preview endpoint, manual section texts (the human narrative is written in the downloaded DOCX).

## Reports screen contract (structured preview, manual sections, AI switch)

Paths are exactly those called by `apps/web/features/reports/api.ts`. Permissions: reading needs `project:read`, writing needs `report:draft` on the project.

Layout. The sections of the screen (mock-up `docx/mdp-v2.html`: SECS) come from the project configuration `projects.settings.reports.layout` (zod schema `reportLayoutSchema`, `apps/worker/integrations/src/reports/layout.ts`): `{ runningTitle, sections: [{ key, title, state: generated|template|manual, site?, ai?, blocks: [...] }] }`. A paragraph is a text with `{name}` tokens; each token is declared under `values` and computed from the indicators of the project (value, ratio, share of a category, list of categories, staff of the sites, period). No figure is written in the code of the routes. Without a layout the sections are the fields of the template (previous behaviour).

| Method and path | Result |
|---|---|
| `GET /report-templates?projectId=` | Each template also carries `sections: [{ key, title, kind: generated\|template\|manual }]` (from the project layout; `placeholders` keeps the same list when a layout exists) |
| `GET /reports/:id/sections` | `{ items: [{ key, title, kind, hasData, aiDraftStatus }] }` in layout order (`kind`: generated = "Généré", template = "Modèle", manual = "À rédiger") |
| `GET /reports/:id/preview?section=KEY` | `SectionPreview` below; `section` defaults to the first one |
| `PUT /reports/:id/sections/:s` `{ body }` | `{ savedAt }`; only for `manual` sections (409 `section_not_manual` otherwise); text up to 50 000 characters; audited (`report.section.save`) |
| `GET /ai-settings?projectId=` | `{ allowed, enabled, provider, model }`: `allowed` = the administrator allowed AI for the project (`PUT /projects/:id/ai`) and a provider is configured for the country; `enabled` = the switch of the screen, false by default and always false while not allowed; `provider` = host name of the endpoint |
| `PUT /ai-settings` `{ projectId, enabled }` | Same shape. Needs `report:draft`; switching on is refused (409 `ai_disabled`) while not allowed; audited (`ai.project.toggle`) |
| `POST /ai-payload` `{ projectId, templateId, parameters, sections? }` | `{ provider (host), model, payload, payloadSha256, sections }`: exactly what would be sent (aggregates only), nothing is sent or logged. 409 `ai_disabled` unless allowed and switched on |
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
  aiDraft: { text, model, generatedAt, status } | null   // newest non rejected draft of the section; always a draft
}
```

Controls kept: values are aggregates computed with the registered providers and the states of the report parameters (nothing outside them); `provisional` is explicit whenever states outside validated and published are included; no individual record is read; AI is off until the administrator allows it and the switch is on, and a draft never enters a section or a file before a person accepts or edits it; nothing is published automatically. A value that cannot be computed is shown as `-` (computed part), never invented.

Layout tokens (`values` of a section): `period` (pattern with `{from}` `{to}`), `scalar` (indicator, optional site, `int|words|decimal`, suffix), `ratio` (numerator over the sum of parts, as "pour cent" or "%"), `unitShare` (value of an administrative unit over the whole scope), `categories` (main categories of a breakdown with their shares: "Boeny (96 %), Melaky (3 %)"), `categoryShare`, `siteShares` (share of a category at each site of the layout), `siteRank`, `staff` (enumerators and supervisors of the site pages), `siteText` (description from the site pages, not highlighted). Blocks: `heading`, `paragraph` (`**bold**` allowed, `tone: muted`), `line` (daily series of indicators, whole scope or one site), `bars` (categories of a breakdown or one share per site), `manual`. The demonstration layout is `packages/db/scripts/demo/report-layout.ts`.

Word export of a project with a layout: a template that contains the loop `{#report_sections}` (`{section_no} {section_title}`, `{#paragraphs}{para}{/paragraphs}`, `{#figures}{figure_caption}{#figure_lines}{line_label} {line_value}{/figure_lines}{/figures}`) receives the same ten sections as the screen, text only (charts need a paid module): a figure becomes its caption and one line per series (period total) or bar. Text saved in a manual section is inserted; otherwise "(Section à rédiger par la mission.)". An accepted or edited AI draft is added with the mark "Brouillon IA - relu".

## AI narrative (R-RP-4 to R-RP-7)

Disabled by default. Enabled per project by an administrator; the provider is configured per country.

| Method and path | Result |
|---|---|
| `GET|PUT /ai/provider` (admin) | `{ configured, endpoint, model, protocol, timeoutSeconds, credentialsSet, credentialsHint }`. PUT `{ endpoint (https), model, protocol, apiKey? (write-only; null removes), timeoutSeconds }` |
| `GET|PUT /projects/:projectId/ai` | `{ projectId, enabled }`; PUT `{ enabled }` is administrator only |
| `GET /reports/:id/ai-payload?sections=a,b` | Exact payload that would be sent, its SHA-256, provider and model. Sends and logs nothing |
| `POST /reports/:id/ai-draft` `{ sections?, confirmPayloadReviewed: true }` | `201 { payloadLogId, drafts[] }`; drafts are `pending`, `isDraft: true` |
| `GET /reports/:id/drafts` | `{ items }` |
| `PATCH /reports/:id/drafts/:draftId` `{ action: accept\|reject\|edit, text? }` | Human review. Rejected drafts never enter a file; pending ones only with `includePendingDrafts`; all inserted text keeps the mark "Brouillon IA - a relire" / "relu" |
| `GET /ai/payload-logs?projectId=` | Every payload sent: `{ endpoint, model, payload, payloadSha256, status, createdAt }` |

The payload is validated by a strict schema before the call (`kind`, locale, period, data states, indicators with geography/value pairs, section instructions): any other key, free text field or string over its limit fails with `payload_not_aggregate`. The log row and the audit event are written before the network call. No automatic publication exists: a draft only reaches a file after a version is requested.

## Outbound export (R-IO-1 to R-IO-5, R-VW-4)

Pipeline: selection (provider rows for mapped indicators) -> state filter -> mapping (indicator -> target element, unit -> target unit) -> transformation (`scale`, `decimals`, `integer`) -> connector payload -> send -> response handling -> retry -> journal. Connectors implement `ExportConnector` (`src/export/connectors/types.ts`) and are registered in `registry.ts`; `dhis2` and `flatfile` exist.

Eligible states for a job = target `exportableStates` intersected with the project's workflow configuration (`getExportableStates`, backend-core) and the batch provider's own list. They are checked at job creation (422) and again when the job runs; rows in other states are dropped and counted in `excludedCount`.

| Method and path | Result |
|---|---|
| `GET /connectors` (admin) | `{ items: ["dhis2", "flatfile"] }` |
| `GET /export-targets` | Admin: all; others: targets usable on their `export:run` projects |
| `POST /export-targets` (admin) | `{ name, kind, projectId?, config, secret? (write-only), exportableStates, trigger: manual\|scheduled\|on_publish, schedule?, enabled, liveEnabled }` -> `201`. Response never contains the secret, only `secretSet`, `secretHint` (last 4 characters of secrets of 12+ characters) |
| `GET|PATCH /export-targets/:id` (admin) | PATCH any field; `secret: null` removes it |
| `GET|PUT /export-targets/:id/mappings` | PUT replaces `{ mappings: [{ indicatorCode, targetElement, targetOptions, transform, enabled }] }`; previous and new values audited |
| `GET|PUT /export-targets/:id/unit-mappings` | `{ unitMappings: [{ unitCode, targetUnit }] }` (takes precedence over the reference data id) |
| `POST /export-targets/:id/test` | `{ ok, detail }` (DHIS2: `GET /api/system/info`) |
| `POST /export-jobs` | `{ targetId, projectId, period, unitCodes?, mode: dry_run\|live, states?, force? }` -> `202 job` (`200` with `duplicateOf` when an identical job is already queued/running) |
| `GET /export-jobs?targetId&projectId` | `{ items }` |
| `GET /export-jobs/:id` | `{ id, status, mode, scope, rowCount, excludedCount, summary, attempts, nextAttemptAt, error, payloadSha256, hasArtifact... }` |
| `GET /export-jobs/:id/payload` | The secret-free payload and its hash (the audit reference) |
| `POST /export-jobs/:id/retry` | New job (`retryOf`) from a `failed`/`partial`/`refused` one, full re-send |
| `GET /export-jobs/:id/artifact` | File produced by file connectors, audited |

Job status: `queued`, `running`, `succeeded`, `partial`, `failed`, `dry_run`, `retry_wait`, `refused`. Transient errors (network, 5xx, 429) go to `retry_wait` with backoff 30 s, 2 min, 10 min, 30 min, 1 h up to `maxAttempts` (5); 401/403 and import rejections are not retried.

Triggers: `manual`; `scheduled` (`schedule: { frequency: daily\|weekly\|monthly, hour, minute (UTC), weekday?, dayOfMonth?, periodType }`, exports the last complete period; the job is `live` only if the target is `liveEnabled`, otherwise dry-run); `on_publish`: the workflow calls `enqueueOnPublishExports(db, { projectId, period, actorId })` from `@mdp/integrations` when a dataset is published (no call is wired yet, see report).

## DHIS2 connector (R-DH-1 to R-DH-4)

`config`: `{ baseUrl (https), authType: basic\|token, username?, importStrategy (CREATE_AND_UPDATE), periodType (weekly...), dataSet?, timeoutSeconds }`; the secret is the password or the API token. Values are sent as `POST {baseUrl}/api/dataValueSets?importStrategy=...&dryRun=false` with `{ dataValues: [{ dataElement, orgUnit, period, value, categoryOptionCombo?, attributeOptionCombo? }] }`. Periods use DHIS2 identifiers (`2026W2`, `202601`, `2026Q1`, `2026`, `20260105`) from the target's `periodType`.

The import summary (HTTP status, status, counts imported/updated/ignored/deleted, conflicts, message) is stored on the job (`summary`) and returned by the job endpoints. Both the legacy flat summary and the 2.38+ envelope are read.

Re-sending a period (R-DH-4): the same keys (element, org unit, period, options) are upserted by DHIS2, so nothing is duplicated; additionally a local ledger (`export_ledger`) skips values unchanged since the last successful transmission (`summary.skippedUnchanged`); `force: true` re-sends everything (DHIS2 then reports them as ignored/updated). A corrected value is sent as an update.

Nothing assumes a real instance (question Q11): tests run against an in-memory DHIS2 stand-in (`test/fake-dhis2.ts`). `liveEnabled` stays false on new targets.

## Flat file connector

`config`: `{ format: csv\|xlsx, delimiter: , ; tab, fileNamePrefix }`. Columns `element, org_unit, unit_code, indicator, period, value`. CSV is UTF-8 with BOM, RFC 4180 quoting, formula-neutralised cells. The file is kept on the job (`artifact`) and downloaded from `/export-jobs/:id/artifact`.

## Interfaces towards other agents

`registerProviders({ indicators, batches })` (`@mdp/integrations`) must be called at start-up by the code that owns the real data:

- `IndicatorValueProvider.getValues({ projectId, period, geographyCodes?, indicatorCodes?, states })` -> `{ indicators, values[{ indicatorCode, geographyCode ("*" = whole scope), geographyName, periodStart, periodEnd, value, dataState }], dataAsOf, batchIds }`. Must honour `states`; `dataAsOf` must be a data timestamp, never "now" (determinism).
- `ExportableBatchProvider.getRows({ projectId, period, unitCodes?, indicatorCodes?, states })` -> aggregate rows with `unitCode`, `externalUnitId?` and `dataState`.

The analytics implementation (`registerAnalyticsProviders`, `@mdp/analytics/providers`) is registered by the worker at start-up, which generates the files (table `report_runs`), and lazily by the web routes (`ensureProviders` in `_lib.ts`) for the AI payload preview and export checks. Besides districts and the country total, it returns one value per monitoring site (`geographyKind: "site"`, code = site code) and, for breakdown indicators named in `indicatorCodes`, one value per category (`geographyKind: "category"`) plus the base `*`.

Until registered, report generation and exports answer `provider_unavailable` (501). Test doubles: `apps/worker/integrations/test/fixtures.ts`.

## Worker

`startIntegrationsWorker({ db })` (called from `apps/worker/src/index.ts`) polls every 5 s: due scheduled targets, then queued report versions, then queued/retry-due export jobs. The tables `report_runs` and `export_jobs` are the queues, claimed with `FOR UPDATE SKIP LOCKED` (several workers are safe; jobs left `running` for 15 minutes are reclaimed). pg-boss is not used for these jobs because the web process creates the work and does not depend on pg-boss.

## Secrets (R-NF-10)

Export target secrets and the AI key are encrypted with AES-256-GCM (key derived from `SECRET_KEY` by HKDF), stored as `v1:iv:tag:ciphertext`, decrypted only inside the call to the remote system, never returned, never written to payloads, job rows, logs or audit values. Rotating `SECRET_KEY` makes stored secrets unreadable: re-enter them.
