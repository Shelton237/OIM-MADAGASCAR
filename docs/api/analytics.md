# API Analytics: indicators, aggregates, dashboards, map, thresholds, alerts

Owner: `backend-analytics`. Requirements: R-DB-1 to R-DB-8, R-MP-1 to R-MP-8, R-AL-1 to R-AL-8, R-NF-6, R-NF-7, R-NF-13.
Code: route handlers in `apps/web/app/api/(analytics)/analytics/`, engine and services in `apps/worker/analytics` (package `@mdp/analytics`), request schemas and view types in `packages/shared/src/analytics.ts`, tables in migrations `0040` to `0045`.

## Conventions

- Base path `/api/analytics`. Conventions, session cookie, CSRF rule, error format and codes are those of `docs/api/users.md` (`401 unauthenticated`, `403 forbidden`, `404 not_found` also for projects the caller cannot read, `422 validation_failed`, `409 conflict`).
- Every route checks the session and `can()` on the project server-side. Reads need `data:read`, key figures and charts never expose a single respondent.
- **Every data response carries**, at the top level, the three fields requested by R-DB-6 and R-MP-5:
  - `asOf`: ISO timestamp of the last verification of the pre-aggregates behind the response (`null` if never computed);
  - `provisionalShare`: share (0 to 1) of records that are neither validated nor published among the records included;
  - `stateBreakdown`: `{ ingested?, provisional?, under_review?, validated?, published? }` record counts (each record counted once).
  - `minCount`: minimal cell size below which a count is replaced (`suppressed: true`, value `null`); default 5, project setting `settings.analytics.minCellSize` (R-NF-13). Applied to unit/site scopes, side panels, breakdowns, drill-down aggregates; **not** applied to national totals nor to the choropleth and symbol layers (volumes of flows, not individuals).
- Filters shared by the read endpoints (query string):

| Parameter | Meaning |
|---|---|
| `projectId` (uuid, required unless stated) | Project |
| `from`, `to` (`YYYY-MM-DD`) | Period, inclusive. `lastDays=N` is accepted instead (ends on `to`, default today in `Indian/Antananarivo`) |
| `step` or `grain` (`day`\|`week`\|`month`) | Period grain of series and map. Weeks start on Monday |
| `adminUnitIds` (csv of unit ids) | Administrative units (any level); values of the units are summed |
| `siteIds` (csv of site ids) | Monitoring sites; wins over `adminUnitIds` |
| `formId` | Form (`forms.asset_uid`) restriction |
| `fields` | Filter on arbitrary form fields (R-DB-3). Either the dashboard format `[{ "field", "op": "eq"\|"neq"\|"in", "values": [] }]` (conditions are AND-ed) or a filter tree `{ "op": "and"\|"or"\|"not"\|"eq"\|"neq"\|"gt"\|"gte"\|"lt"\|"lte"\|"in"\|"nin"\|"contains"\|"exists"\|"missing"\|"between", ... }` (see `filterNodeSchema`). JSON-encoded. Served from the observations (result flagged `source: "observations"`, cached 60 s), not from pre-aggregates |
| `validatedOnly=true` | Only `validated` and `published` records. Otherwise every state but `rejected` counts. `states=a,b` selects explicit states |
| `locale` (`fr`\|`en`) | Language of resolved labels; default is the user's locale, fallback `fr` |

Records in state `rejected` are never counted (SRS 6.2). Shares are computed on the server on integer counts (largest remainder method for single-choice questions).

## Indicators (configuration, never code)

An indicator is a JSON definition validated by `indicatorDefinitionSchema`:

| `definition.kind` | Meaning | Contract `kind` |
|---|---|---|
| `count` | Number of records, optional `filter` on form fields | `count` |
| `sum` | Sum of a numeric `field` (numeric strings accepted) | `count` |
| `ratio` | `numerator` / `denominator` (each a `count` or `sum` with its own `filter`), times `scale` (100 for %) | `rate` |
| `breakdown` | Distribution of a (`multiple`) choice `field`: one value per answer, plus `base` (records that answered) and missing | `count` |

`GET /indicators?projectId=&locale=` -> `{ items: Indicator[] }`, active indicators of the project, ordered by `display.sortOrder`:

```
Indicator = { id, code, name, label, unit: string|null, kind: "count"|"rate", dimensions: ("none"|"time"|"site"|"adminUnit"|"field")[],
  nameI18n: {fr,en?}, unitI18n, description, formKey, definitionKind, definition, classification: {method, classes, breaks?, palette?},
  display: {decimals, kpi, sortOrder, direction, mapLayer, theme?, questionType?, favourable?, choiceLabels?}, drilldownFields, status, version,
  rebuildPending, computedAt, projectId }
```
`name` and `label` are the same resolved string. `dimensions` lists what the builder may offer: `count`/`sum`/`ratio`: `none, time, site, adminUnit`; `breakdown`: `none, field, time`.

Administration (`project:update`; every change audited as `indicator.create|update|archive`):
`POST /indicators` (body `createIndicatorSchema`), `GET|PATCH|DELETE /indicators/:id` (`DELETE` archives). Changing `definition` or `formKey` increments `version` and sets `rebuildPending`; the worker rebuilds the aggregates of that indicator within a minute.

## Computation (R-NF-7)

Tables: `indicator_aggregates` (per indicator, grain day/week/month, period, unit level country/region/district/commune/site, unit, site, data state, category: additive `value`, `denominator`, `n_records`), `indicator_runs` (freshness), `analytics_state` (watermark). The worker job `analytics.tick` (every minute) finds the days whose observations or lot state changed since the watermark, rewrites those days and rolls up weeks and months; `analytics.reconcile` rebuilds everything every night at 02:00 (Indian/Antananarivo). A page never computes. Source: the contract views `analytics_observations`, `analytics_units`, `analytics_sites` (see "Data source" below).

## Generic query, drill-down and export (dashboard widgets)

### `GET /query`
Parameters: the shared filters, plus `indicatorId` (id **or** code), `groupBy` (`none`\|`time`\|`site`\|`adminUnit`\|`field`), `step`, `groupField` (must be the field of a `breakdown` indicator), `compareDays` (1 to 366, `groupBy=none` only: `previousValue` and `deltaPct` then compare the last N days of the period with the N days before, instead of the preceding window of the same length; `value` stays the whole period; widget option `options.compareDays`).
Result `QueryResult`:

```
{ asOf, provisionalShare, stateBreakdown, source: "aggregates"|"observations", unit, recordCount, base, minCount, suppressed,
  value, previousValue, deltaPct,              // groupBy none (previous = preceding window of the same length when from and to are set)
  series: [{ key, label, points: [{ x, label?, y, suppressed? }] }],   // time: x = period start; site/adminUnit/field: x = id or key
  columns: [{ key, label, numeric? }], rows: [{ ... }] }               // tabular form of the same data (table widget)
```
`groupBy=time` on a breakdown indicator returns one series per answer (stacked bars). `groupBy=adminUnit` uses the district level (`level=region|district|commune` to change).

### `GET /records`
Same filters plus `indicatorId`, `limit` (1-500, default 100), `offset`. Result `{ columns, rows, total, asOf, individualLevel, minCount }`. Default: the daily aggregate rows behind the widget (small cells suppressed). `individual=true` returns observations restricted to the indicator's `drilldownFields`; it needs a record-level role (`data:edit` or `data:validate`: analyst, reviewer, administrator), otherwise `403`, and is audited (`analytics.drilldown_records`).

### `GET /export`
Same parameters plus `format=csv|xlsx` and `content=widget` (default: the table of `/query`) `|aggregate|records`. Needs `export:run`, is audited (`analytics.export`). CSV is UTF-8 with BOM, formula-injection safe; XLSX has an `Info` sheet with the data timestamp and the provisional share.

### `POST /widgets/query`
Stateless evaluation of a widget given as configuration (`widgetQuerySchema`: `{ projectId, widget, globalFilters }`), all nine widget types, local filters overriding global ones. Result `{ widgetId?, data, meta }` (`meta` = `AnalyticsMeta`).

## Dashboards (R-DB-1, R-DB-7)

Shape used by the dashboards front-end (`apps/web/features/dashboards/types.ts`):

```
DashboardConfig = { id, projectId, name, description?, visibility: "private"|"project", isDefault, ownerId: string|null, ownerName?,
  updatedAt, filters: FilterSet, widgets: WidgetConfig[] }
WidgetConfig = { id, type: keyFigure|timeSeries|bar|stackedBar|donut|gauge|table|text|map, title, layout:{w,h}, indicatorId?, groupBy?, groupField?, step?, filters: FilterSet, options }
```
`FilterSet` is stored as sent (`period`, `adminUnitIds`, `siteIds`, `formId`, `fields`, `validatedOnly`; a widget key overrides the dashboard key, R-DB-4); the client turns it into `/query` parameters. `visibility: "project"` = shared with every user of the project; `private` = owner and project managers/administrators.

| Method and path | Who | Result |
|---|---|---|
| `GET /dashboards?projectId=` | `data:read` | `{ items: DashboardSummary[] }` (id, projectId, name, visibility, isDefault, ownerId, ownerName, updatedAt). The default dashboard of the project is created on first access from the indicators flagged `display.kpi` / `display.mapLayer` |
| `GET /dashboards/:id` | `data:read` | `DashboardConfig` |
| `POST /dashboards` `{ projectId, name, description?, visibility, filters, widgets }` | `dashboard:build` | `201 DashboardConfig`, owner = caller |
| `PUT /dashboards/:id` `{ name, description?, visibility, filters, widgets }` | owner, or project manager/administrator, or any `dashboard:build` holder for the default dashboard | replaces the whole composition |
| `DELETE /dashboards/:id` | same | not allowed on the default dashboard (`409`) |
| `POST /dashboards/:id/reset` | same, default dashboard only | restores the factory composition (R-DB-7) |

The factory composition restored by `POST /dashboards/:id/reset` (and used to create the default dashboard on first access) is `projects.settings.analytics.defaultDashboard` (`{ filters, widgets }`, widgets name their indicators by **code**) when present and valid, otherwise the generic composition built from the `display.kpi` / `display.mapLayer` flags. The demonstration project (`docs/ops/demo-data.md`) uses it.

Default dashboard: `ownerId` is `null`, `isDefault: true`, `visibility: "project"`. Audited: `dashboard.create|update|delete`.

## Map (R-MP-2 to R-MP-7)

`day` is any date inside the displayed period; with `step` it selects the period `[start of step, end of step]`. `indicator` is an indicator id or code. `level` is `region|district|commune` (default `district`). Geometries are served by ingestion/PMTiles; items are keyed by the **unit code** (`national_code`, else IOM code).

| Path | Result |
|---|---|
| `GET /map/layers?projectId=` | `MapLayerDef[]` (array): thematic layers (R-MP-7) grouped by `display.theme`, restricted to the user's projects (all readable projects when `projectId` is absent): `{ id, label, indicators: [{ id, label, unit, kind: "count"\|"rate", classification, levels }] }` |
| `GET /map/timeline?projectId=&indicator=` | `{ start, end, steps: ["day","week","month"], valueByPeriod: [{ date, value }], asOf }` (R-MP-6) |
| `GET /map/choropleth?projectId=&indicator=&day=&step=&level=&validatedOnly=` | `{ indicatorId, unit, level, day, items: [{ unitCode, unitId, name, value\|null, thresholdBreached, alertCount, alertSeverity?, state, provisionalShare }], classification: {method, classes, breaks}, legend: {min, max, breaks, unit}, asOf, provisionalShare, stateBreakdown }`. Every unit of the level is listed (`value: null` = no data). Classes are computed over **all periods** so that colours do not jump while the slider moves; manual breaks come from the indicator configuration (R-MP-2) |
| `GET /map/symbols?projectId=&indicator=&day=&step=` | `{ indicatorId, unit, day, items: [{ siteId, name, unitCode, lon, lat, value, provisionalShare, alertCount, alertSeverity? }], asOf }` (R-MP-3) |
| `GET /unit/:code?projectId=&indicator=&day=&step=&level=` | `DetailResponse` side panel of a district/region/commune (R-MP-5) |
| `GET /site/:id?projectId=&indicator=&day=&step=` | `DetailResponse` of a site |

`DetailResponse = { kind: "unit"|"site", code, name, level?, indicator: {id,label,unit,kind}, value|null, trend: [{date,value}], latest: [{at,label,value}] (newest first, aggregated days only), recordCount, stateBreakdown, lastUpdate, alerts: {count,critical}, minCount, suppressed, siteHref?, bySite?: [{ siteId, name, value }] }`. Under the small-cell floor `value`, `trend`, `latest` are emptied and `suppressed` is `true`.
`state` of a choropleth item is `validated` when no record is provisional and `provisional` otherwise; `alertSeverity` is the highest of the live alerts of the unit (R-MP-4).

## Monitoring points (design 02) and survey (design 03)

These screens are driven by project configuration `projects.settings.analytics`, never by code:
`sitePages: { entries, exits, origin, destination, transport, sex?, observed?, ageBands: [{ key, label:{fr,en}, female, male }], tables?, silentAfterHours, forms?, unresolved?, sites? }` (`entries` to `sex` are **indicator codes** of the project). `sex` is a breakdown with keys `female` / `male`; `tables.{origin,destination,transport}` = `{ sort: "order"|"count", order: [choice keys], rounding?: "round"|"largest_remainder" }` (row order and share rounding of the tables); `forms` = `[{ formKey, name, version? }]` (forms listed by `/meta`, only those that have records at the point); `unresolved` = `{ flagField, labelField }` (record fields that say whether the place is unresolved and its label); `sites` = per site code `{ description:{fr,en}, collectionSchedule:{fr,en}, enumerators, supervisors, dailyAverageObserved }`, and the indicator `display` hints for surveys (`questionType`, `favourable`, `choiceLabels`). If a page is not configured its endpoints answer `200` with `null` figures.

| Path | Result |
|---|---|
| `GET /site-summary?projectId=` | `{ zone, activeSites, enumeratorCount?, supervisorCount? }`. The two counts are the sums of `sites[code].enumerators` / `supervisors` over the active sites; absent when `sites` is not configured |
| `GET /sites/:id/kpis?from&to&validatedOnly[&projectId]` | `{ asOf, provisionalShare, dailyAverageObserved, entriesTotal, exitsTotal, entriesShare (0-100, one decimal), minCount }`. `dailyAverageObserved` is `sites[code].dailyAverageObserved` when the project declares it, otherwise (entries + exits) / days with data |
| `GET /sites/:id/meta` | `{ description, forms: [{ name, version? }], collectionSchedule, lastSubmissionAt, silentAfterHours, unresolvedLabelCount }`. `description` and `collectionSchedule` are strings in the request locale (from `sites[code]`), `lastSubmissionAt` is the latest observation instant of the site, `unresolvedLabelCount` the number of distinct labels of the site whose record has `unresolved.flagField = "yes"` |
| `GET /sites/:id/origins`, `/destinations` | `ShareTable { asOf, provisionalShare, base, minCount, rows: [{ key, label, count\|null, share\|null (0-100), suppressed? }] }`. Rows follow `tables.<table>.sort` (count descending by default); `share` is the largest remainder share (sum 100) unless `tables.<table>.rounding = "round"` (each share rounded on its own, the sum may be 99 or 101, as in the design capture) |
| `GET /sites/:id/profile` | `{ asOf, provisionalShare, base, minCount, directionShare: {entries, exits}\|null, sexShare: {female, male, base}\|null, femaleShareByAgeBand: [{ key, label, female, male, base }], transportModes: ShareRow[] }`. `sexShare` is the split of **all** interviews of the site (`sitePages.sex`), whatever their age band; it is not the weighted mean of the bands |
| `GET /series?siteId=&indicators=entries,exits&from&to&validatedOnly[&projectId]` | `{ asOf, provisionalShare, series: [{ key, label, points: [{ x, y }] }], minCount }`. `indicators` are indicator codes; without `projectId` the project is the first readable one that defines them. Also accepts `unitId`, `grain` |
| `GET /survey?projectId=` | `{ items: [{ formId, name }] }`: forms that have `breakdown` indicators |
| `GET /survey/:formId/summary` | `{ form: {name}, description?: {fr,en}, respondentCount, asOf, provisionalShare, minCount }`. `description` is `projects.settings.analytics.survey.description` (omitted when not configured) |
| `GET /survey/:formId/questions?siteId=&from&to&validatedOnly` | `{ items: [{ questionKey (= indicator code), label, type: single\|multiple\|yesno, base, yesShare?, choices: [{ choiceKey, label, count, share, suppressed? }], favourable?, suppressed, asOf, provisionalShare }] }`. Shares are on the base of the question (answering records), missing is not a choice, unless the indicator `display` says otherwise: `choiceOrder: [keys]` (answers in the order of the form, answers nobody gave are returned with `count: 0, share: 0`), `shareRounding: "round"` (each share and `yesShare` rounded on its own to an integer, the sum may differ from 100), `shareBase: "respondents"` (shares and `base` count all respondents of the form, unanswered included). `type: "multiple"` questions (select_multiple) give shares of respondents whose sum exceeds 100. `?siteIds=` filters by point |

`GET /context?projectId=` -> `{ project: {id,name}, asOf, lastDataAt, indicators: n }` for the page sub-title (`lastDataAt` = last time the aggregates actually changed).

## Thresholds (R-AL-1 to R-AL-3, R-AL-6)

Needs `threshold:manage` to write (project manager, administrator), `data:read` to read. Request/response types: `createThresholdSchema`, `updateThresholdSchema`, `ThresholdView` in `@mdp/shared`.

| Method and path | Notes |
|---|---|
| `GET /thresholds?projectId=` | `{ items: ThresholdView[] }` |
| `POST /thresholds` | `201 ThresholdView` |
| `GET /thresholds/:id` | |
| `PATCH /thresholds/:id` | any subset; unsent fields are never reset |
| `DELETE /thresholds/:id` | `{ ok: true }`; alerts and their history of this threshold go with it (the audit record stays) |

Rule (`rule`): `{ type: "absolute", operator: "gt"|"gte", value, windowDays }` (indicator summed over the last `windowDays` days) or `{ type: "relative", percent, days, minCurrent, zeroBaselineValue }` (the last `days` days compared with the preceding `days` days: breach when the rise exceeds `percent`; ignored below `minCurrent`; with a zero baseline the percentage is undefined and the rule breaches only when `zeroBaselineValue` is set and reached). Evaluated at `targetLevel` (`country|region|district|commune|site`), for every unit or site, or only `targetIds`; `overrides[{ targetId, value?|percent? }]` set a different parameter for one unit/site. `states` selects the data states counted (default: all but rejected, so provisional data raises alerts). `breakdown` indicators cannot carry thresholds.
**Every create, update and delete is written to the audit log in the same transaction** with actor, timestamp, previous and new value: actions `threshold.create`, `threshold.update`, `threshold.delete`.

## Alerts (R-AL-4, R-AL-5, R-AL-8)

| Method and path | Notes |
|---|---|
| `GET /alerts?projectId=&status=active\|open\|acknowledged\|resolved\|all&severity&indicatorId&thresholdId&unitId&siteId&from&to&limit&offset` | `{ items: AlertView[], total, counts: { open, acknowledged, critical } }`. `active` = open or acknowledged. History = `status=resolved` or `all` |
| `GET /alerts/:id` | `{ alert, events: [{ id, type, at, actor, data }] }`, events: `raised`, `notified`, `repeated`, `notification_suppressed`, `acknowledged` (`data.via = "link"` from an acknowledgement link), `escalated`, `resolved` (append-only, DB trigger) |
| `POST /alerts/:id/acknowledge` `{ note? }` | needs `data:comment` on the project; records actor and timestamp; `409` unless the alert is open; audited `alert.acknowledge` |

A project can opt out of the automatic evaluation with `settings.analytics.evaluateAlerts = false` (alerts are then managed outside the engine; used by the demonstration project whose data stops in June 2026).

Life cycle: evaluation runs after every aggregate refresh (and every 5 minutes). A breach creates one `open` alert per condition (threshold x unit/site) and queues one notification per recipient. While the alert stays `open` and breached, it is notified again at most once per `minRepeatMinutes` (R-AL-8); `acknowledged` alerts are not repeated. When the condition clears the alert becomes `resolved`. A condition that flaps (resolved then raised again) inside the interval raises the alert but **suppresses the notification** (`notification_suppressed`). The alert is rendered on the map through `thresholdBreached` / `alertCount` and in the dashboard through `GET /alerts`.

Notifications (notification gateway, ADR-0021, `docs/api/workflow.md` "Notification gateway"): a raise or a repeat calls `enqueueNotification()` in the transaction of the alert (`source: "alert"`, events `alert_raised` / `alert_repeated`, `priority: "critical"` for a critical threshold, `dedupeKey: alert:<id>:<kind>:<time>`); the core dispatcher delivers by e-mail, Teams, webhook, SMS or WhatsApp according to each user's preferences, with quiet hours, caps and the fallback chain for critical alerts. The payload holds aggregates only (indicator, place, value, window, link). The former outbox `alert_notifications` is kept read-only for history since migration 0077 (its pending e-mails were moved to `notification_outbox`); the second SMTP client of this domain is gone. An unacknowledged critical alert is escalated to the project managers after the country delay (`escalated` history event). Users reached by a message get a single-use acknowledgement link (`/a/<token>`).

Recipients (`recipients`, at most 50): `{ kind: "user", userId }` (must be an active member of the project or an administrator, otherwise `422`; a former member is skipped at send time), `{ kind: "role", role: "country_analyst"|"hq_reviewer"|"project_manager" }` (members of the project at send time), or an external address in the historical shape `{ channel: "email", address }` (stored unchanged, still accepted). Users and roles follow their own channel preferences; external addresses get e-mail without acknowledgement link.

## Data source (contract with ingestion and workflow)

The engine reads three views (migration `0045`) built on the real tables: `analytics_observations` (from `submissions` joined with `forms`, `sites`, `admin_units` and the lot state from `dataset_submissions` / `datasets`; `data` = the raw KoBo payload plus `_subject_count`; `updated_at` moves on re-normalisation **and** on a change of lot state), `analytics_units`, `analytics_sites`. Field paths in indicator definitions are payload keys (flat keys such as `group/field` first, then dotted paths). Test suites use the identical `analytics_feed_*` tables.
Known limit: a record moved to another day is repaired by the nightly reconcile.

## Providers for reports and exports (backend-integrations)

`apps/worker/src/index.ts` calls `registerAnalyticsProviders(db)` (`@mdp/analytics/providers`) which calls `registerProviders({ indicators, batches })` of `@mdp/integrations`:
- `IndicatorValueProvider.getValues`: aggregates of the active non-breakdown indicators over the period (`geographyCode "*"` = whole scope, otherwise unit codes; default: national + every district with data), restricted to the requested `states`; `dataState` is the **least advanced** state present in the figure; `dataAsOf` is the last time the aggregates changed (deterministic for unchanged data), never "now".
- `ExportableBatchProvider.getRows` / `getProjectExportableStates`: one row per unit with its `externalUnitId` (`admin_units.dhis2_org_unit_id`); states from the workflow configuration of the project (R-VW-4).
The web process does not register them: report and export work is done by the worker.

## Audit actions

`indicator.create|update|archive`, `threshold.create|update|delete`, `alert.acknowledge`, `dashboard.create|update|delete`, `analytics.export`, `analytics.drilldown_records`.

## Performance

Index and execution-plan notes for 100,000 submissions: `docs/api/analytics-performance.md`.
