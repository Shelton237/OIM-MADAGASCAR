# API Ingestion: KoBo, forms, geographic reference, quarantine

Owner: `backend-ingestion`. Requirements: R-KB-1 to R-KB-8, R-GEO-1 to R-GEO-4, R-NF-8. Design: `docs/design/06-*.md`.
Conventions (session cookie, CSRF same-origin check, error format `{ error: { code, message, details? } }`, `x-request-id`) are those of `docs/api/users.md`. Base path `/api/ingestion`. Dates are ISO 8601 strings.
Schemas: `packages/shared/src/ingestion.ts` (`ADMIN_LEVELS` lives there; analytics imports it). Services: `apps/worker/ingestion/src` (`@mdp/ingestion`). Routes: `apps/web/app/api/(ingestion)/ingestion/`.

## Authorisation

| Scope | Rule |
|---|---|
| Connector, discovery, global catch-up, reference writes (units, aliases, boundaries, sites) | `connector:manage` (administrator) |
| Forms, journal, quarantine | Administrator: all. Project manager (`form:map` on a project): only forms mapped to, and quarantine entries touching, his projects. Others: `404`/empty |
| Reference reads (`units`, `units/search`, `sites`, `boundaries`) | any signed-in user |
| `webhook` | no session; shared secret |

Errors: `401 unauthenticated`, `403 forbidden`, `404 not_found`, `409 conflict` (duplicate code or alias, connector not configured), `422 validation_failed`, `502 kobo_error` (KoBo unreachable or refusing, `details.koboCode`).

## Connector (R-KB-1, R-KB-8)

`ConnectorView`: `{ status, statusMessage, configured, source: "database"|"environment"|"none", baseUrl, authStatus: "unconfigured"|"ok"|"error"|"unauthorized", tokenSet, tokenLast4, webhookSecretSet, webhookSecretSource: "database"|"environment"|"none", webhookSecretLast4, webhookUrl, restServiceActive, lastWebhookAt, lastCatchupAt, lastSubmissionAt, catchUpIntervalMin, failureCount, alertAfterFailures, alertRecipients[], lastError, lastCheckedAt }`. **The token is never returned**, only `tokenLast4`. `webhookUrl` is `${APP_BASE_URL}/api/ingestion/webhook` (null when `APP_BASE_URL` is not a valid URL). `webhookSecretLast4` is only set for a secret generated in the console.

`status` (console state) is derived as follows:

| `status` | When | Console label |
|---|---|---|
| `not_configured` | no server URL, or no real token (empty or placeholder such as `not-configured`) | Non configuré |
| `untested` | URL and real token saved (database or environment) but `authStatus` is still `unconfigured`: saving a new token or a new URL resets to this state | À tester |
| `ok` | last test or catch-up succeeded | Connecté |
| `unauthorized` | KoBo answered 401 (or 403 on the asset list) to the last test | Jeton refusé |
| `error` | last test or catch-up failed otherwise (network, 5xx, unexpected answer) | Erreur |

In `not_configured` and `untested`, `failureCount` is 0, `lastError` is null and the scheduled catch-up makes no call, writes no journal row and sends no alert. `POST /connector/test` works as soon as a URL and a token exist (`tokenSet`), whatever the status; it is the only way out of `untested`. A manual `POST /runs/catch-up` stays possible in every state.

| Method and path | Result |
|---|---|
| `GET /connector` | `ConnectorView` |
| `PUT /connector` any subset of `{ baseUrl, token, catchUpIntervalMin (1-1440), alertAfterFailures (1-100), alertRecipients (emails, max 20) }` | updated `ConnectorView`. `token` is write-only and stored encrypted. Changing `baseUrl` resets the status. Audited without secrets |
| `POST /connector/test` | `{ ok, status, code?, message? }`; stores the outcome (`authStatus`, `lastError`, `lastCheckedAt`). One call, no in-request retry. `status` is `unauthorized` for a KoBo 401 or 403, `error` otherwise |
| `POST /connector/webhook-secret` | `201 { secret, last4 }`; the secret is shown once, only a hash is kept. Rotating invalidates the previous secret immediately. Audited (last 4 only) |

## Webhook (R-KB-3)

`POST /webhook[?asset=<assetUid>]`, body = the KoBo submission JSON (max 2 MiB). Secret in header `x-mdp-webhook-secret` (KoBo REST Service "custom HTTP header") or `Authorization: Bearer <secret>`. Answers in under 2 s and does no processing.

KoBo REST Service settings (one service per KoBo project): endpoint `${APP_BASE_URL}/api/ingestion/webhook?asset=<assetUid>`, type **JSON**, custom HTTP header `x-mdp-webhook-secret` = the shared secret. The console (KoBo connector page and per-form panel) shows these values.

Form identification: the `asset` query parameter (1-64 characters `[A-Za-z0-9_-]`) when present, otherwise the payload's `_xform_id_string` (set by KoBo to the asset uid). An unknown form triggers a discovery; failing that, the submission is kept under a placeholder unmapped form.

Secret precedence (**database wins**): once a secret has been generated with `POST /connector/webhook-secret`, only that secret is accepted and `KOBO_WEBHOOK_SECRET` is ignored. Before that, `KOBO_WEBHOOK_SECRET` is accepted as a bootstrap secret only when it is not a placeholder (`not-configured`, `changeme`, empty, ...) and has at least 16 characters; otherwise every call is refused (`401`).

| Status | Meaning |
|---|---|
| `202 { status: "accepted", duplicate: boolean }` | queued (`duplicate: true` when an identical UUID is already queued) |
| `400` / `413` / `422` | not JSON or not an object / too large / no valid `_uuid` |
| `401` | missing or wrong secret |
| `429` | rate limited (`retry-after`) |
| `503` | queue unavailable; KoBo retries, and the scheduled catch-up recovers anyway |

Processing is asynchronous (pg-boss) and idempotent on the KoBo UUID: any number of deliveries, by webhook or catch-up, produce one row. The raw payload is stored unmodified.

## Forms and versions (R-KB-1, R-KB-2, R-KB-4, R-KB-7)

`Form`: `{ id, assetUid, name, koboStatus, projectId|null, attachmentsPolicy: "reference"|"copy" (`copy` is stored but not implemented yet: attachments stay referenced; the console offers it as "coming soon"), normalisation, currentVersionId, submissionCount, lastSubmissionAt, lastCatchupAt, consecutiveFailures, lastError, versions: [{ id, number, koboVersionId, status: "active"|"archived", fieldCount, changes, deployedAt, createdAt, submissionCount, dataKept }] }` (newest version first). `normalisation` = `{ time: { field?, timezone }, place: { regionField?, districtField?, communeField?, labelField?, geopointField?, siteField? }, subject: { kind, countField?, attributes }, excludeFields?: string[] }`. Every value is a question path from the form catalog. `excludeFields` lists personal questions dropped from the payload before storage (R-NF-15); it applies to data received after the change only. The console ("Correspondance des champs") sends it; the key is honoured once the shared zod schema carries it (until then it is stripped). A `422 validation_failed` answer carries `details: [{ path: ["normalisation", ...], message }]`, shown next to the matching control.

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
| `POST /forms/:id/catchup` `{ mode?: "incremental"\|"full" }` | `202 { queued, jobId }`. `full` re-reads the whole history of the form (console: "Rattrapage complet", confirmed) |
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
| `POST /units/import` `{ rows: [{ level, name, nationalCode?, iomCode?, dhis2OrgUnitId?, parentCode?, aliases? }] }` | `{ created, updated, aliasesAdded, errors: [{ row, message }] }` (rows matched on level and code; parents before children) |
| `GET /units/:id/aliases` / `POST /units/:id/aliases` `{ alias }` / `DELETE /units/:id/aliases/:aliasId` | name variants; `409` if another unit has it |
| `GET /boundaries` | `{ items }` boundary sets with `source`, `vintage`, `isCurrent`, `units` |
| `POST /boundaries` `{ name, source, vintage, licence?, notes?, level, codeProperty?, features[] (GeoJSON Polygon/MultiPolygon), makeCurrent? }` | `201 { attached, unmatchedCodes[], ... }`; sites are re-attached by point in polygon |

## Monitoring sites (R-GEO-2)

`Site`: `{ id, code, name, type: "point_of_entry"|"flow_monitoring_point"|"health_facility"|"other", latitude, longitude, unitId, unitName, unitAssignment: "auto"|"manual"|"none", iomCode, dhis2OrgUnitId, active }`.

| Method and path | Result |
|---|---|
| `GET /sites?type&unitId&q&unattached&limit&offset` | `{ items: Site[], total }` |
| `POST /sites` `{ code, name, type?, latitude, longitude, unitId?, iomCode?, dhis2OrgUnitId? }` | `201 Site`; the unit is found by point in polygon, `unitId` is the manual fallback |
| `GET /sites/:id`, `PATCH /sites/:id` | `Site` |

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

## KoBo client behaviour (apps/worker/ingestion/src/kobo.ts)

`KoboError.code`: `unauthorized` (HTTP 401: the token itself is refused; connector-level), `forbidden` (HTTP 403: the token is valid but may not read this asset; **per-form** error, the catch-up must not stop the other forms; a 403 whose body says the credentials are invalid, e.g. DRF `"Invalid token."`, is reported as `unauthorized`), `not_found`, `rate_limited` (429), `server_error` (5xx), `network` (unreachable or timeout), `bad_response`, `not_configured`. Routes answering `502 kobo_error` put this code in `details.koboCode`.

Throttling: a 429 or 503 carrying `Retry-After` (seconds or HTTP date) of at most 60 s is retried in-request, at most twice; a longer or missing `Retry-After` fails at once (`KoboError.retryAfterMs` carries the requested delay when known) and the scheduled catch-up retries with its own back-off. `POST /connector/test` never retries. Each attempt has its own timeout (20 s by default).

Identical consecutive failures are folded into one journal row (`details.repeatCount`, `details.firstAt`).
