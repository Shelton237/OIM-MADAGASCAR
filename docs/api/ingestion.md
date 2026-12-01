# API Ingestion: KoBo, forms, geographic reference, quarantine

Owner: `backend-ingestion`. Requirements: R-KB-1 to R-KB-8, R-GEO-1 to R-GEO-4, R-NF-8. Design: `docs/design/06-*.md`.
Conventions (session cookie, CSRF same-origin check, error format `{ error: { code, message, details? } }`, `x-request-id`) are those of `docs/api/users.md`. Base path `/api/ingestion`. Dates are ISO 8601 strings.
Schemas: `packages/shared/src/ingestion.ts` (`ADMIN_LEVELS` lives there; analytics imports it). Services: `apps/worker/ingestion/src` (`@mdp/ingestion`). Routes: `apps/web/app/api/(ingestion)/ingestion/`.

## Authorisation

| Scope | Rule |
|---|---|
| Connector, discovery, global catch-up, reference writes (units, aliases, boundaries, sites) | `connector:manage` (administrator) |
| Forms, journal, quarantine | Administrator: all. Project manager (`form:map` on a project): only forms mapped to, and quarantine entries touching, his projects. Others: `404`/empty |
| `submissions` (list of the submissions received for a project) | `data:read` on the project (every project role and the administrator); otherwise `404` |
| Reference reads (`units`, `units/search`, `units/codes`, `units/completeness`, `sites`, `boundaries`) | any signed-in user |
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
| `PUT /connector` any subset of `{ baseUrl, token, catchUpIntervalMin (1-1440), alertAfterFailures (1-100), alertRecipients (emails, max 20) }` | updated `ConnectorView`. `token` is write-only and stored encrypted. Changing `baseUrl` resets the status. Audited without secrets. `baseUrl` must be `https` (plain `http` only with `ALLOW_INSECURE_OUTBOUND=true`), without credentials and not a private, loopback or reserved address unless its host is listed in `OUTBOUND_ALLOWED_PRIVATE_HOSTS`: otherwise `422 outbound_refused` (`details.reason`). The stored token is bound to the origin (scheme, host, port) of `baseUrl`: a new origin without `token` in the same request is refused, `422 credentials_required` (`details: { previousOrigin, origin }`). The `KOBO_API_TOKEN` of the environment is only used with the origin of `KOBO_BASE_URL` (ADR-0022) |
| `POST /connector/test` | `{ ok, status, code?, message? }`; stores the outcome (`authStatus`, `lastError`, `lastCheckedAt`). One call, no in-request retry. `status` is `unauthorized` for a KoBo 401 or 403, `error` otherwise. `code: "refused"` when the outbound guard refuses the URL (private address after DNS resolution, plain http, or a 3xx answer: redirects are never followed, the final URL must be configured) |
| `POST /connector/webhook-secret` | `201 { secret, last4 }`; the secret is shown once, only a hash is kept. Rotating invalidates the previous secret immediately. Audited (last 4 only) |

## Webhook (R-KB-3)

`POST /webhook[?asset=<assetUid>]`, body = the KoBo submission JSON (max 2 MiB). Secret in header `x-mdp-webhook-secret` (KoBo REST Service "custom HTTP header") or `Authorization: Bearer <secret>`. Answers in under 2 s and does no processing.

KoBo REST Service settings (one service per KoBo project): endpoint `${APP_BASE_URL}/api/ingestion/webhook?asset=<assetUid>`, type **JSON**, custom HTTP header `x-mdp-webhook-secret` = the shared secret. The console (KoBo connector page and per-form panel) shows these values.

Form identification: the `asset` query parameter (1-64 characters `[A-Za-z0-9_-]`) when present, otherwise the payload's `_xform_id_string` (set by KoBo to the asset uid). An unknown form triggers a discovery; failing that, the submission is kept under a placeholder unmapped form.

Secret precedence (**database wins**): once a secret has been generated with `POST /connector/webhook-secret`, only that secret is accepted and `KOBO_WEBHOOK_SECRET` is ignored. Before that, `KOBO_WEBHOOK_SECRET` is accepted as a bootstrap secret only when it is not a placeholder (`not-configured`, `changeme`, empty, ...) and has at least 16 characters; otherwise every call is refused (`401`).

| Status | Meaning |
|---|---|
| `202 { status: "accepted", duplicate: boolean }` | queued (`duplicate: true` when an identical UUID is already queued) |
| `400` / `413` / `422` | not JSON or not an object / too large / no valid `_uuid`. The body is read as a stream and refused (`413 payload_too_large`) as soon as more than 2 MiB **bytes** arrived, whatever `Content-Length` declares (absent, chunked or false) and whatever the characters are |
| `401` | missing or wrong secret |
| `429` | rate limited (`retry-after`) |
| `503` | queue unavailable; KoBo retries, and the scheduled catch-up recovers anyway |

Processing is asynchronous (pg-boss) and idempotent on the KoBo UUID: any number of deliveries, by webhook or catch-up, produce one row. The raw payload is stored as received, except the questions listed in the form's `normalisation.excludeFields` (personal data, R-NF-15), which are removed before anything is written: at reception, before the body enters `ingestion_inbox`, when the form is known and mapped (ADR-0027), and in every case before the `submissions` row (see "Personal data" below).

## Forms and versions (R-KB-1, R-KB-2, R-KB-4, R-KB-7)

`Form`: `{ id, assetUid, name, koboStatus, projectId|null, attachmentsPolicy: "reference"|"copy" (`copy` is stored but not implemented yet: attachments stay referenced; the console offers it as "coming soon"), normalisation, currentVersionId, submissionCount, lastSubmissionAt, lastCatchupAt, consecutiveFailures, lastError, source: "kobo"|"xlsform", offline, xlsformIdString, attachedAt, versions: [{ id, number, koboVersionId, status: "active"|"archived", fieldCount, changes, deployedAt, createdAt, submissionCount, dataKept }] }` (newest version first). `source`, `offline`, `xlsformIdString` and `attachedAt` describe a form imported from an XLSForm file (see "XLSForm import"); `koboStatus` is `offline` while it waits for its KoBo asset. `normalisation` = `{ time: { field?, timezone }, place: { regionField?, districtField?, communeField?, labelField?, geopointField?, siteField? }, subject: { kind, countField?, attributes, breakdowns? }, excludeFields?: string[], geopointPrecision?: 0-6, requiredFields?: string[], duplicateKey?: string[], rules?: Rule[] }` (quality settings: see "Data quality").

`subject.countField` is one question path or `sum(a, b, ...)` over several questions (a register that counts men, women, boys and girls separately). `subject.breakdowns` = `{ <dimension>: { <category>: <path or sum(...)> } }`, e.g. `{ sex: { male: "sum(men_enter, men_leave)", female: "..." } }`: numeric head counts per category stored with the record as `subject._breakdowns` (the attributes stay at the top level of `subject`); a category whose questions are all unanswered (skipped by a `relevant` condition) is omitted rather than written as 0. `geopointPrecision` rounds every GPS answer (the configured `place.geopointField`, any question named like a GPS point and KoBo's `_geolocation`) to that many decimals before storage (3 = about 100 m), for webhook, catch-up and reprocess alike; absent, coordinates are stored as received. Every value is a question path from the form catalog. `excludeFields` lists personal questions dropped from the payload before storage (R-NF-15); it applies to data received after the change only. The console ("Correspondance des champs") sends it; ingestion strips those questions (including inside groups and repeat items) for webhook and catch-up alike, and a reprocess removes newly excluded questions from stored payloads. A `422 validation_failed` answer carries `details: [{ path: ["normalisation", ...], message }]`, shown next to the matching control.

Field references in `normalisation` are question paths (`group/question`). A question inside a **repeat group** is never read implicitly (a plain path to it resolves to nothing); it must be wrapped in one of three functions:

| Reference | Value |
|---|---|
| `count(<repeat path>)` | number of items of the repeat (0 when absent), e.g. `subject.countField = "count(menage)"` |
| `first(<path>)` | value of the question in the first item that has it, e.g. `attributes.headSex = "first(menage/sexe)"` |
| `sum(<path>)` | sum of the numeric values over every item (nested repeats are flattened); no value when none is numeric |
| `sum(<path>, <path>, ...)` | sum over several questions (each one top-level or inside a repeat); no value when none is numeric |

Nothing else of a repeat is normalised: per-item analysis reads the raw payload.

### Data quality (ADR-0019)

Computed at ingestion and by `POST /forms/:id/reprocess`, with the configuration of the form at that time:

| Setting | Effect |
|---|---|
| `requiredFields?: string[]` (max 200) | Questions counted by the **completeness** (`submissions.completeness`, share answered, 0..1). Absent: the questions marked `required` in the XLSForm version of the submission, outside repeats and without a `relevant` condition on the question or its groups. `[]`: no completeness. Excluded questions never count. Below 1: flag `incomplete` |
| `duplicateKey: string[]` (max 20, default `[]`) | **Duplicate signature**: these answers (text trimmed, case folded) + event date + place (site, else unit, else quarantine key) + project, hashed (`submission_keys.duplicate_key`). Every listed answer must be present. A record whose signature matches an earlier usable record of the project that is not a revision of the same KoBo submission gets `duplicate_of` and the flag `duplicate_suspected` (at ingestion: any earlier stored record; at reprocess: earlier in `(submitted_at, id)` order). Empty: no detection |
| `rules: Rule[]` (max 100, default `[]`) | `Rule = { field, kind: "range"\|"required"\|"regex"\|"outlier", min?, max?, pattern?, zscore? }`. Each failure adds the flag `<kind>:<field>`. `range`: numeric answer in `[min, max]` (at least one bound; a non-numeric answer fails). `required`: answered. `regex`: whole text answer matches `pattern` (Unicode, max 200 characters, must compile). `outlier`: \|z\| > `zscore` (default 3) against the mean and sample deviation of the last 5000 usable answers of the form over one year (flat payload key; at least 30 answers, else no judgement; cached 10 min per worker). A missing answer fails only `required` |

The **delay** `submissions.delay_hours` = submission time − event time, in hours (2 decimals), null when the event time fell back to the submission time. Flags `location_from_point` and `event_time_from_submission` are informational (`INFORMATIONAL_QUALITY_FLAGS`); every other flag is an anomaly on the Validation screen. `NORMALISATION_VERSION` is 2: rows normalised before have no metrics until the form is reprocessed (`docs/runbooks/qualite-des-donnees.md`).

| Method and path | Result |
|---|---|
| `GET /forms?projectId&mapped=true\|false&q` | `{ items: Form[] }` |
| `POST /forms/discover` | admin. `{ total, created, updated, attached: [{ formId, assetUid, idString }] }`: lists the KoBo assets as unmapped forms; an asset whose `content.settings.id_string` is that of an offline form (XLSForm import) takes that form over instead of creating one (`attached`) |
| `POST /forms/import-xlsform` multipart `file` (.xlsx, 5 MiB max), optional `applyPreset` (`"false"` to only propose) | admin. `201` when the form was created, `200` when a version was added to the form bearing the same `id_string`. See "XLSForm import" |
| `GET /forms/:id` | `Form` |
| `PATCH /forms/:id` any subset of `{ projectId \| null, attachmentsPolicy, normalisation }` | updated `Form`. Mapping needs `form:map` on the target project (and the current one). Earlier submissions follow the mapping. Audited |
| `GET /forms/:id/schema` | `{ versionId, fields[], choices[] }` of the current version. `field`: `{ path, name, kind: "question"\|"group"\|"repeat", type, dataType, label: {lang: text}, required, choiceList, parentPath, repeatPath, position }`; `choice`: `{ listName, name, label }` |
| `GET /forms/:id/versions/:versionId/fields` | same shape for any version |
| `GET /forms/:id/catalog` | `{ items: [{ path, dataTypes[], typeConflict, versions[], label, inCurrentVersion }] }`: fields merged across versions |
| `POST /forms/:id/sync-schema` | `{ versionId, versionNumber, koboVersionId, created, changes }`; a new version is recorded only when the deployed version changed. Old versions and their data are never altered. On an offline form, first tries to attach it (see "XLSForm import"); `502 kobo_error` with `details.koboCode: "not_found"` when no visible asset bears its `id_string` yet |
| `POST /forms/:id/catchup` `{ mode?: "incremental"\|"full" }` | `202 { queued, jobId }`. `full` re-reads the whole history of the form (console: "Rattrapage complet", confirmed) |
| `POST /forms/:id/reprocess` | `202 { queued, jobId }`: re-normalises stored submissions from their raw payload |

`changes`: `{ added[], removed[], typeChanged: [{ path, from, to }] }`.

### XLSForm import (ADR-0023)

A questionnaire can be configured before the KoBo account exists, from its XLSForm workbook (`survey`, `choices`, `settings` sheets; `label::Language(code)` columns become the KoBo `translations`, `select_one liste` becomes `type: select_one` + `select_from_list_name`, `begin group` spellings are normalised). The file goes through the same schema derivation and versioning as an asset read from KoBo; `settings.id_string` is mandatory (`422 validation_failed`, `details.code`: `invalid_file` | `missing_sheet` | `missing_column` | `missing_id_string` | `empty_survey`).

Result: `{ form: { id, assetUid, name, created, offline }, idString, version: { id, number, koboVersionId, created, changes, fieldCount }, languages[], choiceListIssues: [{ listName, reason: "placeholder"|"external"|"missing", source?, questions[] }], warnings[], preset: { key, label: { fr, en }, normalisation, unresolved[], hints: { found, total }, applied } | null }`.

- A **new** `id_string` creates an *offline* form: `source: "xlsform"`, provisional `assetUid` = `xlsform-<id_string>`, `koboStatus: "offline"`, `attachedAt: null`. It is skipped by the catch-up, the reconciliation and the scheduled schema sync (`skipped: "offline"`), has no REST Service URL, but accepts submissions and carries a full configuration. The version id is `xlsform-<version>-<content hash>`.
- The same `id_string` again records a new version when the content changed (`version.created`), nothing otherwise; the configuration and the mapping are never touched by a re-import. A form already attached to KoBo accepts a file version too (kept archived: the deployed KoBo version stays active).
- **Preset**: the form is recognised from its question names against the table `apps/worker/ingestion/src/presets/normalisation-presets.ts` (ADR-0004: declarative data, one entry per questionnaire, bare names resolved to unique paths, `count(...)`/`first(...)`/`sum(...)` passed through). Bundled: `dtm-fmr` (flow monitoring register: `subject.kind = group`, head count `sum()` of the eight counters, breakdowns `sex`/`ageGroup`/`direction`, site, date, admin levels, GPS rounded to 3 decimals) and `dtm-fms` (flow monitoring survey: `individual`, sex, age group, nationality, `familySize = count(famille_repondant)`, health answers `test_vih`, `date_test_vih`, `antecedent_sante`, `antecedent_autre` excluded, enumerator name, phone and free remarks excluded). The proposal is **applied only when the form is created** (`applied: true`) so that personal questions are excluded before any data arrives (R-NF-15); otherwise it is returned for the administrator (`unresolved` lists the names the file does not have). It stays editable in the console.
- **Choice lists to complete from KoBo** (`choiceListIssues`): `placeholder` = a list reduced to one stand-in value (`region=region`), `external` = read from an attached file on KoBo (`search('<source>')` appearance), `missing` = referenced but absent. Values received for those questions are labels, matched against the geographic reference like any label (quarantine otherwise).
- **Attachment**: `POST /forms/discover` (also run by the scheduled catch-up) and `POST /forms/:id/sync-schema` read the detail of each KoBo asset not yet known while offline forms are waiting; an asset whose `content.settings.id_string` matches takes the offline form over: `assetUid`, `koboStatus` and name updated, `attachedAt` set, audit `form.attach`; id, configuration, versions, submissions and project mapping are kept. An asset the token cannot read (403/404) is skipped. After attachment the REST Service URL of the form is valid and the next schema sync records the deployed KoBo version.

Audit: `form.import_xlsform` (creation) or `form.import_xlsform_version`, with the file name, version and preset key; journal row `source: "schema_sync"`, `details.kind: "xlsform_import"`.

Synthetic material for tests and demonstrations (no real data): `apps/worker/ingestion/test/fixtures/xlsform/{fmr,fms}-synthetic.xlsx` (same structure as the IOM forms, fictitious enumerator list) and the generator `syntheticFmrSubmissions` / `syntheticFmsSubmissions` (`@mdp/ingestion`, `synthetic.ts`) producing KoBo-shaped submissions from a derived schema.

## Journal and catch-up (R-KB-3b, R-KB-6)

| Method and path | Result |
|---|---|
| `GET /runs?formId&projectId&result&source&failuresOnly&from&to&limit&offset` | `{ items: [{ id, at, formId, form, koboUuid, source, result, error, errorCode, retryCount, details }], total }`, newest first. `result`: `success\|duplicate\|failure\|quarantined\|ignored\|alert`; `source`: `webhook\|catchup\|schema_sync\|discovery\|reprocess\|manual\|connector` |
| `POST /runs/catch-up` `{ mode? }` | admin. `202 { queued, jobId }`: catch-up of every mapped form |
| `GET /submissions?projectId&formId&siteId&state&q&from&to&sort&limit&offset` | Data screen. `{ items: [{ id, koboId, formId, form, siteId, siteCode, site, submittedAt, observedOn, receivedVia, state, qualityFlags, completeness, delayHours, locationLabel, datasetId, datasetCode }], total, forms: [{ id, name, count, attention, unresolvedPlaces }], summary: { total, attention, unresolvedPlaces, lastSubmittedAt } }`, `sort` = `received_desc` (default) `\|received_asc\|reference_asc\|reference_desc` (KoBo number, submissions without a number last), `limit` 1-200 (default 25) |

**Submissions received (`GET /submissions`).** Reception metadata and quality only: no enumerator name and no normalisation error text are returned, and no answer either, with one exception, `locationLabel` (R-NF-13, R-NF-15). Usable rows only (ADR-0010): a superseded revision or a submission deleted in KoBo is not listed. `state` is the reception state derived from what ingestion stored, in this order: `error` (normalisation failed), `unresolved` (place in quarantine), `duplicate` (`duplicate_of` set), `to_check` (at least one quality flag that is not informational), `received`. It is **not** a validation state: the validation circuit lives on the batches and is not changed by this list. `from` / `to` (`YYYY-MM-DD`, inclusive) bound `observed_on`; `q` matches the start of the KoBo number (`koboId`) or of the identifier, or a part of the form name. `locationLabel` is the place label as received (free text typed by the enumerator), only while it is unresolved and **only for the roles that resolve places** (`form:map` on the project or `connector:manage`, the audience of the quarantine); it is `null` for every other reader. `summary` and `forms` (the forms that have submissions, choices of the form filter for every role) cover the project and the period whatever the other filters: `attention` = submissions whose state is not `received`, `unresolvedPlaces` = distinct unresolved place labels. The read is not audited (no individual answer is exposed); the individual drill-down of analytics keeps its own rule and audit.

After `alertAfterFailures` consecutive failures (form or connector level) one alert job is queued to `alertRecipients` (journal row `result: "alert"`), delivered through the notification gateway (ADR-0021: an address of a platform user follows that user's channel preferences); a success re-arms it. A scheduled catch-up runs every `catchUpIntervalMin` and re-reads the last 24 h before the form cursor.

**Error scope.** Only a refused token (HTTP 401), an unreachable KoBo or a KoBo server error stop the run and count at connector level (`authStatus: "unauthorized"` only for 401). An HTTP 403 or 404 on one asset (form shared without the data permission, form deleted in KoBo; KoBo error code `forbidden` / `not_found`) is a failure **of that form only**: form `lastError`, form streak and alert, journal row with `errorCode` = the KoBo code and `details.status`; the other forms are caught up normally. Scheduled runs then skip that form during its backoff (1 min doubling up to 1 h, from `forms.catch_up_failed_at`); a manual run always tries it.

**Large histories (resumable runs).** Pages come sorted by `_submission_time`; after every page stored without error the form cursor (`catch_up_cursor`) is saved, and a page with a failure stops the cursor there so the next run reads it again. Known submissions are recognised per page with one query. A first run, or `mode: "full"`, is a *full pass*: `forms.catch_up_backfill_cursor` records its progress and, when the run stops (time budget = 75 % of the 1 h job expiry, optional `timeBudgetMs` in the job), the next run *resumes* from it (1 s re-read, no 24 h overlap) instead of starting again; a full pass requested while one is pending resumes it. A connector with a pending full pass on a non-failing form is due at the next minute tick, without waiting for `catchUpIntervalMin`. Forms are served least recently caught up first; at least one form per run. Result per form: `{ pass: "incremental"|"full"|"resume", pages, fetched, inserted, duplicates, failed, rejected, superseded, complete, skipped?: "backoff"|"time_budget", error? }`.

### Reconciliation (deletions, validation status, old edits)

A periodic job (`ingestion.reconcile`, every `kobo_connectors.reconcile_interval_min`, default 1440 = daily, 60-10080; not yet exposed by `PUT /connector`, set it in the database) runs for each mapped form whose first full pass is complete. Per form, cheaply:

1. lists `_id`, `_uuid`, `_submission_time`, `_validation_status` of every KoBo submission (`fields` projection, sorted by `_id`, 5000 per page); a listing shorter than the `count` announced by KoBo postpones the form;
2. **deletions**: a live row whose `_uuid` and `_id` are no longer listed gets `kobo_deleted_at` (soft delete: kept for audit, excluded from analytics); it is restored if KoBo lists it again. Safety net: if more than half of the live rows (and more than 20) would be flagged, nothing is flagged and a form failure `reconcile_mass_deletion` is journaled and alerted (typically a token that sees only part of the submissions);
3. **validation status**: `_validation_status.uid` (`validation_status_approved`, `validation_status_not_approved`, `validation_status_on_hold`) is stored in `submissions.validation_status` (also at ingestion). Nothing is excluded on it yet; rules can filter `not_approved` later;
4. **missing revisions**: a listed `_uuid` that is not stored is fetched (`query={"_uuid":{"$in":[...]}}`, at most 2000 per form and run) and ingested when it is an edit (its `_id` is known) or older than the catch-up cursor (a loss the incremental window can no longer see). Newer ones are left to the catch-up.

Journal: `source: "catchup"`, `details.kind: "reconcile"` with `{ listed, deleted, restored, validationUpdated, missing, inserted, superseded, ... }`. Same error scope and per-form backoff as the catch-up. There is no HTTP route to start it by hand yet; `enqueueReconcile({ countryId, formId?, requestedBy })` (`@mdp/ingestion/queue`) is the producer for one.

**Edits are found by the listing, not by `_last_edited`.** KoBo keeps `_submission_time` (and `_id`) when a submission is edited and gives it a new `_uuid`, so an edit older than the 24 h overlap is invisible to the catch-up cursor. `_last_edited` is stored when present (`kobo_last_edited_at`) but is not used as a query cursor: it is not populated and queryable on every KoBo server version. Comparing the `_id` / `_uuid` listing with the stored rows detects every edit regardless, at most one reconciliation interval late.

### KoBo edits (supersession)

An edited submission arrives with a new `_uuid`, the same `_id`, `meta/rootUuid` = the original uuid and `meta/deprecatedID` = the revision it replaces. Revisions of one submission are grouped by (form, root uuid) or (form, `_id`) and exactly one stays live: the one no other revision names in `deprecatedID`, then an edit rather than the original, then the latest `_last_edited` / `_submission_time`, then the latest ingestion; so the order of arrival does not matter. Earlier revisions keep their row and payload with `superseded_by` (id of the live revision) and `superseded_at`; the live revision joins the batch (dataset) an earlier revision belonged to (the old link is kept). Concurrent deliveries of two revisions are serialised by a transaction-level advisory lock. The journal row of an edit carries `details.revision = { latestId, superseded[], inheritedDatasetId, reopened? }`. Each edit is audited (`submission.revised`, payload hashes only) and, in the same transaction, a validated or published batch whose composition changes goes back to review (`reopened` = its codes; `docs/api/workflow.md` "Frozen datasets", ADR-0019). The same applies to the deletions and restorations of the reconciliation (`submission.deleted_in_kobo`, `submission.restored_in_kobo`, one audit event per submission).

### Personal data (R-NF-15)

`normalisation.excludeFields` (max 200 entries) lists questions that must never be stored: a full path (`contact/telephone`) or a bare name / path ending (`nom` matches `nom`, `identite/nom`, `menage/nom`, never `prenom`), at any depth, including the items of repeat groups; attachment references of an excluded question (`_attachments[].question_xpath`) are dropped too. The removal happens in the ingestion worker before the row is written, for webhook and catch-up alike; identity and KoBo metadata (`_uuid`, `_id`, `meta/rootUuid`, `_submission_time`, `__version__`, `_validation_status`) are read from the payload as received. Excluding a question later and reprocessing the form (`POST /forms/:id/reprocess`) removes it from the stored payloads (`details.purged` in the journal). The webhook body waits in `ingestion_inbox` (not in pg-boss: the job carries only `{ countryId, inboxId, assetUid, receivedAt, source }`) and is deleted as soon as the worker processed it, on the last attempt, or after `INBOX_FALLBACK_TTL_HOURS` (48 h by default) by the hourly sweep `ingestion.inbox-purge` and the daily retention purge (0078, 0083, ADR-0022, ADR-0027). Jobs queued before 0078 that carry the payload itself are still processed.

**Exclusion before the inbox (ADR-0027).** The receiver looks the form up (URL `asset`, else `_xform_id_string`) without calling KoBo. When the form is known **and mapped to a project**, the same minimisation as the ingestion (`minimiseForStorage`: excluded questions at any depth, their attachment references, `geopointPrecision`) is applied before the `INSERT`, so no personal data waits in the table; KoBo system keys (`_uuid`, `_id`, `_submission_time`, `__version__`, `meta/*`, `_validation_status`, `_last_edited`) are kept whatever the list says. When the form is unknown or not mapped yet, the body is stored as received, the row is flagged `raw_personal_data_possible = true` (with `form_id` when known) and the job is queued with a higher pg-boss priority; the ingestion applies the exclusion when it stores the submission. The webhook answer does not change (`202 { status, duplicate }`).

**Exclusion is one-way.** A question excluded at reception is not in the platform at all: removing it from `excludeFields` later only applies to submissions received afterwards, and a reprocess cannot restore it in earlier ones (the original stays in KoBo). The console says so next to the list.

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

`Site`: `{ id, code, name, type: "point_of_entry"|"flow_monitoring_point"|"health_facility"|"other", latitude, longitude, unitId, unitName, unitAssignment: "auto"|"manual"|"none", iomCode, dhis2OrgUnitId, active, aliases[] }`. `aliases` are other codes or names forms use for the site (`location_aliases.site_id`): `place.siteField` resolves a value by site code, then by site name or alias (accents, case and punctuation ignored), so two KoBo lists with different codes for the same point (`port_intl` in one form, `port_be` in another) map to one site.

| Method and path | Result |
|---|---|
| `GET /sites?type&unitId&q&unattached&limit&offset` | `{ items: Site[], total }` |
| `POST /sites` `{ code, name, type?, latitude, longitude, unitId?, iomCode?, dhis2OrgUnitId?, aliases? }` | `201 Site`; the unit is found by point in polygon, `unitId` is the manual fallback |
| `POST /sites/import` `{ rows: Site input[] (1-1000) }` or `{ preset }` | admin. `{ created, updated, aliasesAdded, preset }`. Rows matched on `code`: existing sites get the new name, type, position and codes (a manual unit attachment is kept, an automatic one recomputed when the position changed) and their aliases completed; one audit event per site. `preset` loads a set bundled with the platform instead of `rows` (`404` unknown preset) |
| `GET /sites/presets` | `{ items: [{ key, label: { fr, en }, sites }] }`: bundled site sets. `dtm-fmp-madagascar` = the 8 DTM flow monitoring points of Mahajanga and Toliara with the codes and labels of the FMR and FMS forms as aliases; approximate public coordinates, to be corrected with IOM's list |
| `GET /sites/:id`, `PATCH /sites/:id` any subset of `{ name, type, latitude, longitude, unitId \| null, iomCode, dhis2OrgUnitId, active }` | `Site`. The code cannot change. `unitId: null` returns the site to automatic attachment; moving a site that is not attached by hand re-runs point in polygon |

The administration console (Administration › Géographie, tabs Couverture, Sites de suivi, Import du référentiel) uses these endpoints; operating guide: `docs/runbooks/import-referentiel-geo.md`.

## Quarantine (R-GEO-3)

Unresolved places are held, never deleted nor guessed. `Entry`: `{ id, label, locationKey, parts, levelHint, occurrences, status: "open"|"resolved", reason: "no_match"|"ambiguous"|"outside_boundaries"|"unknown_site", projectIds[], formIds[], resolvedUnitId, resolvedUnitName, resolvedAt, reintegratedCount, firstSeenAt, lastSeenAt, suggestions?: [{ id, level, name, parentName, score }] }`.

`unknown_site`: the only place information of the submission is a monitoring site code (`place.siteField`) that matches no single active site (no label, no GPS point). The entry has `locationKey` `site:<normalised code>`, label `site <code>`, no `levelHint` and no suggestions. Resolving it maps the code to an administrative unit: held submissions are re-integrated and later submissions with the same code resolve to that unit. Registering the site itself (`POST /sites`) remains the long-term fix. A site code that is unknown while a label or a point resolves the place does not hold the submission (flag `site_unmatched` only).

| Method and path | Result |
|---|---|
| `GET /quarantine?status=open\|resolved\|all&projectId&q&limit&offset` | `{ items: Entry[], total, openCount }` |
| `GET /quarantine/:id` | `Entry` + `sample[]` (up to 10 held submissions) |
| `POST /quarantine/:id/resolve` `{ unitId, createAlias? (default true) }` | `{ id, unitId, reintegrated, aliasCreated }`; held submissions are re-integrated and later occurrences resolve automatically |
| `POST /quarantine/resolve-bulk` `{ ids[] (max 100), unitId, createAlias? }` | `{ results[], reintegrated }` |

### Notification, reminder, escalation

The worker job `ingestion.quarantine-watch` (hourly at minute 12, `QUARANTINE_WATCH_CRON`; `off` disables it) tells people that submissions are waiting on unresolved places. For each project with open entries:

| Step | When | Recipients |
|---|---|---|
| `new` | an entry appeared | administrators, `country_analyst` of the project |
| `reminder` | an entry is still open after `QUARANTINE_REMINDER_HOURS` (24) | the same |
| `escalation` | still open after `QUARANTINE_ESCALATION_HOURS` (48) | the same and `project_manager` of the project; priority `critical` (not held by a digest) |

Messages go through the notification gateway as `ingestion_failure` events (source `ingestion`), so each user's preferences and channels for that event apply. They carry counts and a link to `/admin/geo`, never a label: a label is typed by an enumerator. Nothing is stored: the step comes from the age of the entry (`first_seen_at`), and the dedupe key of the gateway (`quarantine:<step>:<project>:<newest entry of the step>`) makes repeated runs silent. A resolved entry is never mentioned again. Entries that no project claims are reported to the administrators only. An entry that is resolved and later reopened keeps its first date: it re-enters the escalation step without a new message.

## Submission normalisation (SRS 5.1)

Each stored submission carries: `eventAt`/`eventDate` (local date in the form time zone), `locationStatus` (`resolved|quarantined|missing`), `unitId`/`unitLevel`/`siteId`/`locationLabel`, `subjectKind`/`subjectCount`/`subject` (aggregates only), `qualityFlags[]`, `delayHours`, `completeness`, `duplicateOf` (migration 0075, see "Data quality"), `normalisationStatus` (`ok|error`). `analytics_observations.data` carries the metrics as `_delay_hours`, `_completeness`, `_complete` (`yes`/`no`, null when unknown), `_duplicate` (`yes`/`no`) and `_flags` (array, usable with the `contains` filter) for the indicators. Consumers (analytics) read the `submissions` table; only resolved rows with `normalisationStatus = 'ok'` carry a unit.

Lifecycle columns (migration 0070): `root_uuid` (always set: `meta/rootUuid` or the own uuid), `deprecated_uuid`, `kobo_last_edited_at`, `superseded_by` / `superseded_at` (KoBo edit), `kobo_deleted_at` (no longer in KoBo), `validation_status` (KoBo `_validation_status.uid`), `lifecycle_changed_at` (last supersession / deletion change). **A usable row has `superseded_by IS NULL AND kobo_deleted_at IS NULL`**: the analytics view `analytics_observations` applies it and `analytics_dirty_days` reports the day of a row that was superseded or deleted, so the incremental refresh removes it from the aggregates. Any other direct reader of `submissions` must apply the same filter.

## KoBo client behaviour (apps/worker/ingestion/src/kobo.ts)

`KoboError.code`: `unauthorized` (HTTP 401: the token itself is refused; connector-level), `forbidden` (HTTP 403: the token is valid but may not read this asset; **per-form** error, the catch-up must not stop the other forms; a 403 whose body says the credentials are invalid, e.g. DRF `"Invalid token."`, is reported as `unauthorized`), `not_found`, `rate_limited` (429), `server_error` (5xx), `network` (unreachable or timeout), `bad_response`, `not_configured`. Routes answering `502 kobo_error` put this code in `details.koboCode`.

Throttling: a 429 or 503 carrying `Retry-After` (seconds or HTTP date) of at most 60 s is retried in-request, at most twice; a longer or missing `Retry-After` fails at once (`KoboError.retryAfterMs` carries the requested delay when known) and the scheduled catch-up retries with its own back-off. `POST /connector/test` never retries. Each attempt has its own timeout (20 s by default).

Identical consecutive failures are folded into one journal row (`details.repeatCount`, `details.firstAt`).
