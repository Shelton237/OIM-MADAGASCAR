# API Ingestion: KoBo, forms, geographic reference, quarantine

Owner: `backend-ingestion`. Requirements: R-KB-1 to R-KB-8, R-GEO-1 to R-GEO-4, R-NF-8. Design: `docs/design/06-*.md`.
Conventions (session cookie, CSRF same-origin check, error format `{ error: { code, message, details? } }`, `x-request-id`) are those of `docs/api/users.md`. Base path `/api/ingestion`. Dates are ISO 8601 strings.
Schemas: `packages/shared/src/ingestion.ts` (`ADMIN_LEVELS` lives there; analytics imports it). Services: `apps/worker/ingestion/src` (`@mdp/ingestion`). Routes: `apps/web/app/api/(ingestion)/ingestion/`.

## Authorisation

| Scope | Rule |
|---|---|
| Connector, discovery, global catch-up, reference writes (units, aliases, boundaries, sites) | `connector:manage` (administrator) |
| Forms, journal, quarantine | Administrator: all. Project manager (`form:map` on a project): only forms mapped to, and quarantine entries touching, his projects. Others: `404`/empty |
| Reference reads (`units`, `units/search`, `units/codes`, `units/completeness`, `sites`, `boundaries`) | any signed-in user |
| `webhook` | no session; shared secret |

Errors: `401 unauthenticated`, `403 forbidden`, `404 not_found`, `409 conflict` (duplicate code or alias, connector not configured), `422 validation_failed`, `502 kobo_error` (KoBo unreachable or refusing, `details.koboCode`).

## Connector (R-KB-1, R-KB-8)

`ConnectorView`: `{ configured, source: "database"|"environment"|"none", baseUrl, authStatus: "unconfigured"|"ok"|"error"|"unauthorized", tokenSet, tokenLast4, webhookSecretSet, webhookSecretLast4, restServiceActive, lastWebhookAt, lastCatchupAt, lastSubmissionAt, catchUpIntervalMin, failureCount, alertAfterFailures, alertRecipients[], lastError, lastCheckedAt }`. **The token is never returned**, only `tokenLast4`.

| Method and path | Result |
|---|---|
| `GET /connector` | `ConnectorView` |
| `PUT /connector` any subset of `{ baseUrl, token, catchUpIntervalMin (1-1440), alertAfterFailures (1-100), alertRecipients (emails, max 20) }` | updated `ConnectorView`. `token` is write-only and stored encrypted. Changing `baseUrl` resets the status. Audited without secrets |
| `POST /connector/test` | `{ ok, status, code?, message? }`; stores the outcome as the connector status |
| `POST /connector/webhook-secret` | `201 { secret, last4 }`; the secret is shown once, only a hash is kept |

## Webhook (R-KB-3)

`POST /webhook[?asset=<assetUid>]`, body = the KoBo submission JSON (max 2 MiB). Secret in header `x-mdp-webhook-secret` or `Authorization: Bearer <secret>`. Answers in under 2 s and does no processing.

| Status | Meaning |
|---|---|
| `202 { status: "accepted", duplicate: boolean }` | queued (`duplicate: true` when an identical UUID is already queued) |
| `400` / `413` / `422` | not JSON or not an object / too large / no valid `_uuid` |
| `401` | missing or wrong secret |
| `429` | rate limited (`retry-after`) |
| `503` | queue unavailable; KoBo retries, and the scheduled catch-up recovers anyway |

Processing is asynchronous (pg-boss) and idempotent on the KoBo UUID: any number of deliveries, by webhook or catch-up, produce one row. The raw payload is stored unmodified.

## Forms and versions (R-KB-1, R-KB-2, R-KB-4, R-KB-7)

`Form`: `{ id, assetUid, name, koboStatus, projectId|null, attachmentsPolicy: "reference"|"copy", normalisation, currentVersionId, submissionCount, lastSubmissionAt, lastCatchupAt, consecutiveFailures, lastError, versions: [{ id, number, koboVersionId, status: "active"|"archived", fieldCount, changes, deployedAt, createdAt, submissionCount, dataKept }] }` (newest version first). `normalisation` = `{ time: { field?, timezone }, place: { regionField?, districtField?, communeField?, labelField?, geopointField?, siteField? }, subject: { kind, countField?, attributes } }`.

| Method and path | Result |
|---|---|
| `GET /forms?projectId&mapped=true\|false&q` | `{ items: Form[] }` |
| `POST /forms/discover` | admin. `{ total, created, updated }`: lists the KoBo assets as unmapped forms |
| `GET /forms/:id` | `Form` |
| `PATCH /forms/:id` any subset of `{ projectId \| null, attachmentsPolicy, normalisation }` | updated `Form`. Mapping needs `form:map` on the target project (and the current one). Earlier submissions follow the mapping. Audited |
| `GET /forms/:id/schema` | `{ versionId, fields[], choices[] }` of the current version. `field`: `{ path, name, kind: "question"\|"group"\|"repeat", type, dataType, label: {lang: text}, required, choiceList, parentPath, repeatPath, position }`; `choice`: `{ listName, name, label }` |
| `GET /forms/:id/versions/:versionId/fields` | same shape for any version |
| `GET /forms/:id/catalog` | `{ items: [{ path, dataTypes[], typeConflict, versions[], label, inCurrentVersion }] }`: fields merged across versions |
| `POST /forms/:id/sync-schema` | `{ versionId, versionNumber, koboVersionId, created, changes }`; a new version is recorded only when the deployed version changed. Old versions and their data are never altered |
| `POST /forms/:id/catchup` `{ mode?: "incremental"\|"full" }` | `202 { queued, jobId }` |
| `POST /forms/:id/reprocess` | `202 { queued, jobId }`: re-normalises stored submissions from their raw payload |

`changes`: `{ added[], removed[], typeChanged: [{ path, from, to }] }`.

## Journal and catch-up (R-KB-3b, R-KB-6)

| Method and path | Result |
|---|---|
| `GET /runs?formId&projectId&result&source&failuresOnly&from&to&limit&offset` | `{ items: [{ id, at, formId, form, koboUuid, source, result, error, errorCode, retryCount, details }], total }`, newest first. `result`: `success\|duplicate\|failure\|quarantined\|ignored\|alert`; `source`: `webhook\|catchup\|schema_sync\|discovery\|reprocess\|manual\|connector` |
| `POST /runs/catch-up` `{ mode? }` | admin. `202 { queued, jobId }`: catch-up of every mapped form |

After `alertAfterFailures` consecutive failures (form or connector level) one e-mail alert job is queued to `alertRecipients` (journal row `result: "alert"`); a success re-arms it. A scheduled catch-up runs every `catchUpIntervalMin` and re-reads the last 24 h before the form cursor.

## Geographic reference (R-GEO-1, R-GEO-4)

`Unit`: `{ id, level: "region"|"district"|"commune", parentId, name, nationalCode, iomCode, dhis2OrgUnitId, status: "active"|"retired", aliases[], hasBoundary, boundary: { setId, source, vintage }|null }`.

| Method and path | Result |
|---|---|
| `GET /units?level&parentId&q&status&limit&offset` | `{ items: Unit[], total }` |
| `GET /units/search?q&level&limit` | `{ items: [{ id, level, name, parentName, score, ... }] }`: tolerant to accents, case and variants |
| `POST /units` `{ level, parentId?, name, nationalCode?, iomCode?, dhis2OrgUnitId?, aliases? }` | `201 Unit`; `409` duplicate code; `422` wrong parent level |
| `GET /units/:id`, `PATCH /units/:id` `{ name?, parentId?, nationalCode?, iomCode?, dhis2OrgUnitId?, status? }` | `Unit`. Units are never deleted, only retired |
| `POST /units/import[?dryRun=true]` `{ rows: [{ level, name, nationalCode?, iomCode?, dhis2OrgUnitId?, parentCode?, aliases? }] }` (1 to 20 000 rows) | `{ created, updated, unchanged, aliasesAdded, errors: [{ row, message }], dryRun }`. Rows matched on level and code, else on level, name and parent; parents before children. `unchanged`: matched rows whose values are already identical (nothing written). `row` is the 1-based position in the request body. With `dryRun=true` every row is applied in a transaction that is rolled back: same counts and errors as the real import, nothing kept, no audit row. A larger file is sent in several requests ordered region, district, commune, so that parents are committed first |
| `GET /units/codes?level` | `{ items: [{ id, level, code, name, status, hasBoundary }] }`: every unit having a national code, to compare a boundary or site file with the reference before sending it |
| `GET /units/completeness` | `{ levels: [{ level, total, active, withBoundary, withoutBoundary, withoutCode }], sites: { total, active, withoutUnit, withoutCoordinates }, currentBoundarySet: { id, name, source, vintage }\|null }`. Boundary and code counts are over active units; `withoutCoordinates` counts sites at (0, 0), the placeholder of an unknown position (coordinates are mandatory) |
| `GET /units/:id/aliases` / `POST /units/:id/aliases` `{ alias }` / `DELETE /units/:id/aliases/:aliasId` | name variants; `409` if another unit has it |
| `GET /boundaries` | `{ items }` boundary sets with `source`, `vintage`, `isCurrent`, `units` |
| `POST /boundaries[?appendTo=<boundarySetId>]` `{ name, source, vintage, licence?, notes?, level, codeProperty?, features[] (GeoJSON Polygon/MultiPolygon, 1 to 5 000), makeCurrent? }` | `201 { boundarySetId, attached, unmatchedCodes[], sitesReassigned }`; sites are re-attached by point in polygon. A large file is sent in chunks: the first request creates the set, the next ones pass `appendTo` with its `boundarySetId` (the set metadata of their body is then ignored, and the current-set flag stays as the first request left it). `404` if the set is not in the user's country. Each request is audited (`geo.boundaries.import`, then `geo.boundaries.append`) |

## Monitoring sites (R-GEO-2)

`Site`: `{ id, code, name, type: "point_of_entry"|"flow_monitoring_point"|"health_facility"|"other", latitude, longitude, unitId, unitName, unitAssignment: "auto"|"manual"|"none", iomCode, dhis2OrgUnitId, active }`.

| Method and path | Result |
|---|---|
| `GET /sites?type&unitId&q&unattached&limit&offset` | `{ items: Site[], total }` |
| `POST /sites` `{ code, name, type?, latitude, longitude, unitId?, iomCode?, dhis2OrgUnitId? }` | `201 Site`; the unit is found by point in polygon, `unitId` is the manual fallback |
| `GET /sites/:id`, `PATCH /sites/:id` any subset of `{ name, type, latitude, longitude, unitId \| null, iomCode, dhis2OrgUnitId, active }` | `Site`. The code cannot change. `unitId: null` returns the site to automatic attachment; moving a site that is not attached by hand re-runs point in polygon |

The administration console (Administration › Géographie, tabs Couverture, Sites de suivi, Import du référentiel) uses these endpoints; operating guide: `docs/ops/geo-reference-import.md`.

## Quarantine (R-GEO-3)

Unresolved places are held, never deleted nor guessed. `Entry`: `{ id, label, locationKey, parts, levelHint, occurrences, status: "open"|"resolved", reason: "unknown"|"ambiguous"|"outside_boundaries"|..., projectIds[], formIds[], resolvedUnitId, resolvedUnitName, resolvedAt, reintegratedCount, firstSeenAt, lastSeenAt, suggestions?: [{ id, level, name, parentName, score }] }`.

| Method and path | Result |
|---|---|
| `GET /quarantine?status=open\|resolved\|all&projectId&q&limit&offset` | `{ items: Entry[], total, openCount }` |
| `GET /quarantine/:id` | `Entry` + `sample[]` (up to 10 held submissions) |
| `POST /quarantine/:id/resolve` `{ unitId, createAlias? (default true) }` | `{ id, unitId, reintegrated, aliasCreated }`; held submissions are re-integrated and later occurrences resolve automatically |
| `POST /quarantine/resolve-bulk` `{ ids[] (max 100), unitId, createAlias? }` | `{ results[], reintegrated }` |

## Submission normalisation (SRS 5.1)

Each stored submission carries: `eventAt`/`eventDate` (local date in the form time zone), `locationStatus` (`resolved|quarantined|missing`), `unitId`/`unitLevel`/`siteId`/`locationLabel`, `subjectKind`/`subjectCount`/`subject` (aggregates only), `qualityFlags[]`, `normalisationStatus` (`ok|error`). Consumers (analytics) read the `submissions` table; only resolved rows with `normalisationStatus = 'ok'` carry a unit.

## Etat du connecteur (ajout)

`GET /connector` renvoie en plus `status: "not_configured"|"ok"|"error"|"unauthorized"` et `statusMessage`. `not_configured` couvre : pas d'URL ou de jeton, jeton vide ou factice (`not-configured`), ou jeton jamais validé par `POST /connector/test`. Dans cet état `failureCount` vaut 0 et `lastError` est null, et le rattrapage planifié ne fait aucun appel, aucune ligne de journal, aucune alerte. `POST /runs/catch-up` reste manuel. Les échecs identiques consécutifs sont regroupés dans une seule ligne du journal (`details.repeatCount`, `details.firstAt`).
