# API Core: validation workflow, comments, notifications

Owner: `backend-core`. Requirements: R-VW-1 to R-VW-6, R-AC-3, R-NF-11. Design: `docs/design/04-validation.md`.
Conventions (session cookie, CSRF, error format, `x-request-id`) are those of `docs/api/users.md`. Base path `/api/core`.
Schemas: `packages/shared/src/workflow.ts` (zod, import from `@mdp/shared`). Services: `packages/db/src/{datasets,workflow,workflow-config,comments,notifications,notification-channels,notification-contacts,notification-dispatch,notification-webhooks}.ts`; gateway vocabulary and pure policies: `packages/shared/src/notifications.ts`.

## States and default transitions

States (`DatasetState`): `ingested`, `provisional`, `under_review`, `regional_review`, `validated`, `published`, `rejected` (Rejected / Quarantined). `regional_review` is the regional level of the three-level circuit (ADR-0025): a batch there is still provisional, never exportable by default and not frozen.

A project runs a **two-level** circuit (mission, then headquarters: the historical behaviour) or a **three-level** circuit (mission, regional DTM team, headquarters), chosen by `levels` in its workflow configuration. New projects start with three levels; projects that existed before migration 0082 keep two levels (their row was written by the migration, their batches were not touched).

Three levels (default of a new project):

| From | To | Roles (default) | Reason |
|---|---|---|---|
| ingested | provisional | country_analyst | no |
| provisional | under_review | country_analyst | no |
| under_review | regional_review | country_analyst, hq_reviewer (never the submitter, see four eyes) | no |
| under_review | rejected | country_analyst, hq_reviewer | required |
| regional_review | validated | regional_reviewer | no |
| regional_review | rejected | regional_reviewer | required |
| rejected | provisional | country_analyst | no |
| validated | published | project_manager (headquarters) | no |
| validated, published | under_review | country_analyst, hq_reviewer, regional_reviewer, project_manager | required (reopen, R-VW-5) |

Two levels (`levels: 2`, `TWO_LEVEL_TRANSITIONS`):

| From | To | Roles (default) | Reason |
|---|---|---|---|
| ingested | provisional | country_analyst | no |
| provisional | under_review | country_analyst | no |
| under_review | validated | hq_reviewer | no |
| under_review | rejected | hq_reviewer | required |
| rejected | provisional | country_analyst | no |
| validated | published | project_manager | no |
| validated, published | under_review | country_analyst, hq_reviewer, project_manager | required (reopen, R-VW-5) |

The administrator is not in the default rules (separation of duties); a project can add `administrator` to a rule (delegation). Roles are additive on the project. Transitions and roles are configurable per project (below). `defaultTransitions(levels)` and `defaultWorkflowConfig(levels)` (`@mdp/shared`) give the defaults of each circuit.

**Four-eyes rule** (`fourEyes`, default true): the user who moved the batch `provisional -> under_review` (last such transition in the audit log) cannot perform any transition out of `under_review`, whatever their roles. The transition answers `403 forbidden` with `details.reason = "four_eyes"`; `GET /datasets/:id` offers them no transition and lists the blocker `{ code: "four_eyes", count: 1 }`. A project switches it off with `fourEyes: false`.

Visibility (SRS 6.2): `ingested` analyst only; `provisional`, `under_review`, `regional_review`, `rejected` analyst, HQ reviewer and regional reviewer; `validated`, `published` also project manager; administrator sees all. A dataset in a state the caller cannot see answers `404 not_found`, exactly like an unknown id.

Exportable states (R-VW-4): default `validated` and `published`, configurable per project. Reusable from code: `isExportableState(state, config)` (`@mdp/shared`), `getExportableStates`, `isDatasetExportable`, `listExportableDatasetIds`, `listExportableSubmissionIds(db, projectId)` (`@mdp/db`). Submissions without a dataset are never exportable.

## Permissions (added to `can()`)

`dataset:manage` (analyst, manager), `dataset:transition` (analyst, HQ reviewer, regional reviewer, manager), `comment:write` (analyst, HQ reviewer, regional reviewer, manager), `comment:resolve` (same; the author of a thread may also resolve it), `workflow:configure` (manager). Administrators hold all. The role required for each transition comes from the workflow configuration, not from the matrix. Automatic batching: reading the rule and the unbatched count and "Regrouper maintenant" need `dataset:manage`; changing the rule needs `workflow:configure`.

## Errors specific to this module

| HTTP | `code` | Meaning |
|---|---|---|
| 409 | `invalid_transition` | `from -> to` is not configured for the project (also: adding records to a validated/published dataset; a regional decision or hand-over on a batch that is not in `regional_review`) |
| 403 | `forbidden` | The caller holds no role allowed for this transition; `details.reason = "four_eyes"`: the caller submitted the batch (ADR-0025); `details.reason = "regional_mode"`: the project does not record its regional level from an external tool |
| 422 | `validation_failed` | Reason missing (also for a regional rejection), unknown mention, record not in dataset, invalid configuration |
| 409 | `conflict` | `details.reason` is `version_mismatch` (with `currentVersion`), `unresolved_threads` (with `count`) or `validation_required` (with `states`: a report or an AI draft asked for data the project does not consider validated, see "Analysis after validation") |

## Datasets

Dataset: `{ id, countryId, projectId, projectName, code, name, periodLabel, periodStart, periodEnd, state, provisional, version, note, submissionCount, lastAction: { label, at, actor } | null, stateChangedAt, createdAt, frozenAt, compositionSha256, changedAfterValidationAt }`. `provisional` is true until the state is validated or published (display the disclaimer, R-VW-1). `version` increases on every state change. `frozenAt` is set while the dataset is validated or published (its composition is frozen, see "Frozen datasets"), `compositionSha256` is the fingerprint of its last snapshot, `changedAfterValidationAt` is set when a change of its records sent it back to review and cleared by the next validation.

| Method and path | Who | Result |
|---|---|---|
| `GET /datasets?from&to&projectId&state&q&limit&offset` | any member (visible states only) | `{ items: Dataset[], total }`. `from` / `to` (`YYYY-MM-DD`) keep the datasets whose period overlaps those days (bounds included); a dataset without a dated period is always listed |
| `POST /datasets` `{ projectId, code, name?, periodLabel?, periodStart?, periodEnd?, note? }` | `dataset:manage` | `201 Dataset` (state `ingested`); `409` duplicate `code` in the project |
| `GET /datasets/summary?projectId&from&to` | any member | `{ states: [{ state, datasets, submissions }], avgDaysIngestToPublish: number \| null }` for the visible states; the average comes from audit events and is null without publication. `from` / `to` (`YYYY-MM-DD`) limit both to the datasets whose period overlaps those days (bounds included); a dataset without a dated period is always counted |
| `GET /datasets/:id` | visible dataset | Dataset + `allowedTransitions: [{ to, requireReason }]` (computed for the caller, four-eyes rule applied), `blockers: [{ code: "unresolved_threads" \| "four_eyes", count }]`, `exportable`, `workflow: { levels, fourEyes, regionalMode }`, `regionalDecisionAllowed` (the caller may record an external regional decision on this batch), `anomalies: { records, byFlag: [{ flag, count }] }` (usable records with at least one anomaly flag; records per flag, most frequent first, at most 50), `composition: { count, sha256, matchesSnapshot }` (usable records now; `matchesSnapshot` null when never frozen), `sources: string[]` (names of the forms its usable records come from, alphabetical; empty for an empty dataset) |
| `POST /datasets/:id/transitions` `{ to, reason?, expectedVersion? }` | `dataset:transition` + role of the rule | Updated detail. `expectedVersion` gives optimistic concurrency |
| `POST /datasets/:id/regional-decision` `{ decision: "validated" \| "rejected", externalReference, decidedAt?, reason?, expectedVersion? }` | `dataset:transition` + `hq_reviewer`, `project_manager` or administrator; project in `regional.mode = "external"`; batch in `regional_review` | Records the decision of the external regional tool (ADR-0025): the batch moves to `validated` or `rejected` as a transition would (snapshot, version, notifications); `reason` required for a rejection; `decidedAt` ISO date or date-time (default now). Audited `dataset.transition` (`trigger: "regional_decision"`, `externalReference`, `decidedAt`) and `dataset.regional_decision` |
| `GET /api/integrations/datasets/:id/regional-export` | `dataset:transition` + `hq_reviewer`, `regional_reviewer`, `project_manager` or administrator; same mode and state conditions | Hand-over file for the external regional tool: Excel sheet `records` with the columns of `GET /datasets/:id/records` (`submission_id, submitted_at, event_at, site_code, site_name, direction, origin, destination, quality_flags, completeness, delay_hours, duplicate_of, comments, open_threads`), usable records only, no payload and no respondent identity, at most 50 000 rows (`REGIONAL_EXPORT_MAX_RECORDS`). Service `exportDatasetForRegionalReview` (`@mdp/db`), audited `dataset.regional_export`; the file itself is written by the integrations area (`toXlsxTable`) |
| `POST /datasets/:id/submissions` `{ submissionIds: uuid[] }` | `dataset:manage` | `201 { attached, alreadyLinked[] }`; a submission belongs to one dataset |
| `GET /datasets/:id/records?limit&offset&anomalies=true` | visible dataset | `{ items: [{ submissionId, submittedAt, eventAt, site, direction, origin, destination, commentCount, openThreads, qualityFlags[], completeness, delayHours, duplicateOf }], total }`; usable records only (ADR-0010; a link to an id never ingested is still listed); `anomalies=true` keeps the records with at least one anomaly flag; no respondent identity (R-NF-13) |
| `GET /datasets/:id/snapshots?withIds=true` | visible dataset | `{ items: [{ id, state, count, sha256, trigger, createdAt, createdBy, submissionIds? }] }`, newest first; `submissionIds` (sorted) only with `withIds=true` |
| `GET /datasets/:id/history` | visible dataset | `{ items: [{ at, actor, action, from, to, reason, details }] }`, newest first, from the audit log |
| `POST /datasets/:id/corrections` `{ submissionId, field?, previousValue?, newValue?, reason }` | `data:edit` | `{ reopened, datasetId, state }`. See R-VW-5 |
| `GET /datasets/batching?projectId` | `dataset:manage` | `{ projectId, rule, isDefault, unbatched, canConfigure }` (see Automatic batching) |
| `PUT /datasets/batching?projectId` `BatchingRule` | `workflow:configure` | Same shape; missing fields take their default; `422` on an invalid rule |
| `POST /datasets/batching/run` `{ projectId }` | `dataset:manage` | `{ projectId, candidates, attached, created: [{ id, code, followUpOf }], datasets, unbatched }`; runs synchronously |

### Automatic batching
KoBo submissions arrive without a dataset; a submission in no dataset does not appear in the validation workflow and is never exportable. Each project therefore has a batching rule (table `dataset_batching_rules`, service `packages/db/src/batching.ts`, schema `batchingRuleSchema`):

| Field | Values | Default |
|---|---|---|
| `period` | `day`, `week` (ISO, Monday to Sunday), `month` | `week` |
| `splitBy` | `none`, `form`, `site` (monitoring point; records without site go to the `NA` batch) | `form` |
| `timezone` | IANA zone, also checked against PostgreSQL | `DEFAULT_TIMEZONE` env, else `Indian/Antananarivo` |
| `autoCreate` | boolean: the scheduled job processes the project | `true` |
| `initialState` | `ingested`, `provisional` | `provisional` |
| `labelPattern` | letters, digits, `- _ .` and tokens `{project}`, `{period}` (`2026-W10`, `2026-03`, `2026-03-02`), `{split}` (form `xform_id_string` or asset uid, site code), `{start}`, `{end}`; must hold `{period}` or `{start}`, and `{split}` when split | `{project}-{period}-{split}` |

Each submission of the project in no dataset gets a key: period of its normalised event date (`event_date`), or of its submission time in the rule's zone when there is none, plus the split value. It is attached to the latest **open** batch (`ingested` or `provisional`) of that key, created when missing (`period_label` = `start / end` ISO dates, `batch_key`, `batch_seq` on `datasets`). Rules:
- a submission already in a dataset is never moved; datasets created by hand or by the demo seed (`batch_key` NULL) never receive submissions;
- a batch `under_review`, `validated`, `published` or `rejected` is closed: late arrivals of its period go to a **follow-up batch** with the same key, `batch_seq + 1` and code suffix `-2`, `-3`… (a code taken by another dataset gets `.2`, `.3`…); the closed batch records `dataset.auto_followup`;
- changing the rule never changes existing batches: it applies to submissions not yet batched;
- one transaction per project under an advisory lock: idempotent, concurrent runs attach each submission once. The unbatched submissions are scanned once (temporary table), attached with one `INSERT … SELECT`; only the few new batches are created one by one.

Worker job `core.datasets.batch` (`apps/worker/core`): scheduled by `DATASET_BATCHING_CRON` (default `*/15 * * * *`, `off` disables the schedule), processes every active project whose rule has `autoCreate`. On demand: `boss.send("core.datasets.batch", { projectId, force? })` (`force` ignores `autoCreate`). "Regrouper maintenant" (`POST /datasets/batching/run`) applies the rule immediately, even when `autoCreate` is off, with the caller as audit actor.

### Post-validation corrections (R-VW-5)
Any module that edits a record calls `applyCorrectionRule(tx, ctx, { datasetId?, submissionId, field, previousValue, newValue, reason })` (`@mdp/db`) in the same transaction as the edit, or the HTTP route above. The correction is always audited (`dataset.record_corrected`); if the dataset is `validated` or `published` it returns to `under_review` (`dataset.transition` with `trigger: "post_validation_correction"`), whatever the project configuration, and reviewers are notified. Without `datasetId` the dataset is found from the submission link (returns `null` if none).

### Frozen datasets (ADR-0019)
The **composition** of a dataset is the set of its usable submissions (`superseded_by IS NULL AND kobo_deleted_at IS NULL`; a link to an id never ingested counts), computed by the SQL function `dataset_composition(dataset_id)` → `(submission_ids uuid[], submission_count, sha256)`; `sha256` = hex SHA-256 of the lower-case ids sorted in text order and joined with `\n` (`compositionSha256()` in `@mdp/db` computes the same value). Entering `validated` or `published` takes a **snapshot** (`dataset_snapshots`, audit `dataset.snapshot` `{state, snapshotId, sha256, count, trigger}`) and sets `frozenAt` / `compositionSha256`; any other state clears `frozenAt`.

Any module that changes a submission calls `noteSourceChange(tx, { submissionIds, kind })` (`kind`: `kobo_revision`, `kobo_deletion`, `kobo_restoration`) in the transaction of the change. The ingestion worker does it for KoBo edits and for the deletions and restorations found by the reconciliation. Each dataset holding one of the submissions is locked, then:
- frozen and its composition no longer matches the snapshot: back to `under_review` with a system actor, whatever the project configuration (as R-VW-5), `note` = "Modification KoBo après validation", `lastAction` = `reopened`, `changedAfterValidationAt` set; audit `dataset.transition` (`trigger: "source_change"`, `kind`) and `dataset.reopened` (previous `{state, sha256, frozenAt}`, new `{state, sha256, count, reason, trigger, kind, submissionIds (first 100), touchedCount}`); notification `dataset_changed_after_validation`;
- frozen and unchanged composition (e.g. a late old revision): nothing;
- not frozen: audit `dataset.source_changed` (`{state, kind, submissionIds, touchedCount}`) for the history.

Attaching submissions to a validated or published dataset stays refused; automatic batching never touches a closed batch. A post-validation correction also sets `changedAfterValidationAt`.

## Comments (R-VW-2)

Thread: `{ id, threadId, level: "dataset"|"record"|"field", submissionId, fieldName, author: { id, name, roles }, body, mentions[], createdAt, resolved, resolvedAt, resolvedBy, replies: Comment[] }`. Replies: `{ id, parentId, author, body, mentions, createdAt }`. Threads have one level of replies.

| Method and path | Who | Notes |
|---|---|---|
| `GET /datasets/:id/comments?level&submissionId&resolved=true\|false` | visible dataset | `{ items: Thread[] }`, oldest first |
| `POST /datasets/:id/comments` `{ body, level?, submissionId?, fieldName?, parentId?, mentions?: uuid[] }` | `comment:write` | `201`. `record` needs `submissionId`, `field` also `fieldName`; the record must belong to the dataset. A reply (`parentId` = thread root) inherits the target. Mentions must be project members who can see the dataset |
| `POST /comments/:id/resolve` `{ resolved?: boolean }` (default true) | `comment:resolve` or thread author | Resolves or reopens a thread root; idempotent |

Comments are immutable: no edit and no delete API, and a database trigger rejects both (only the resolution columns change). Comments are allowed in every state visible to the caller (deviation from the design sheet, which locks Published/Rejected: see report).

## Workflow configuration (R-VW-3, R-VW-4, ADR-0025)

`GET /projects/:id/workflow` (any member) returns `{ projectId, isDefault, levels: 2 | 3, transitions: [{ from, to, roles[], requireReason }], exportableStates[], blockOnOpenThreads, fourEyes, regional: { mode: "in_platform" | "external" }, reports: { requireValidated } }`.
`PUT /projects/:id/workflow` (`workflow:configure`) replaces it (same body; `levels` defaults to 3, `transitions` omitted takes the defaults of `levels`, `fourEyes` defaults to true, `regional.mode` to `in_platform`, `reports.requireValidated` to true; validated: no duplicate `from>to`, no `from = to`, `ingested` is initial). Audited as `workflow.config_update` with previous and new values. A project without configuration uses the three-level defaults above (`isDefault: true`). Changing `levels` never moves a batch: a batch already in `regional_review` keeps its state and the transitions configured out of it. The reopen after a post-validation correction is not affected by the configuration.

| Option | Values | Default | Effect |
|---|---|---|---|
| `levels` | `2`, `3` | `3` (new projects); `2` written by migration 0082 for existing projects | Which default transitions apply when `transitions` is omitted; whether the regional level exists |
| `fourEyes` | boolean | `true` | The submitter of a batch cannot perform its next transition (above) |
| `regional.mode` | `in_platform`, `external` | `in_platform` | `external`: the regional team decides in its own tool (today the DTM "Data Validator"); the platform offers the hand-over file and `POST /datasets/:id/regional-decision` to the HQ reviewer and the project manager, who are also notified when a batch reaches `regional_review`. No network integration with that tool |
| `reports.requireValidated` | boolean | `true` | Analysis after validation (below) |

### Analysis after validation (ADR-0025)
The headquarters approves, then the analysis is written: with `reports.requireValidated` (default), creating a report, generating a version (`POST /reports/:id/versions|runs`) or asking for AI drafts (`POST /reports/:id/ai-draft`) on a scope that includes a state outside the exportable states answers `409 conflict` with `details.reason = "validation_required"` and `details.states` (the refused states). Projects that allow provisional analysis set `reports.requireValidated: false`; the Reports screen then keeps its explicit "include provisional data" path and the draft stamp (R-RP-8). Central check: `assertAnalysisAllowed(db, projectId, states)` and the pure `analysisBlockedStates(states, config)` (`@mdp/shared`). Automatic deliveries reuse the parameters of the report, checked when the report was created.

## Notifications (R-VW-6)

Events: `dataset_awaiting_review` (to `under_review`; HQ reviewers, plus the country analysts in the three-level circuit since a second member of the mission reviews), `dataset_awaiting_regional_review` (to `regional_review`; regional reviewers, plus HQ reviewers and project managers when `regional.mode = "external"`), `comment_added` (new thread: project members who can see the dataset; reply: thread participants; mentioned users always), `dataset_validated` (analysts and managers; also HQ reviewers in the three-level circuit) and `dataset_rejected` (analysts and managers), `dataset_changed_after_validation` (a KoBo change sent a validated or published dataset back to review, ADR-0019; reviewers and analysts, no actor). The author of the action is never notified, and nobody who cannot see the dataset in its current state.

Workflow events go through the notification gateway (below) like every other message.

## Notification gateway (ADR-0021)

One outbox, one producer function, one dispatcher, several channels: e-mail, Microsoft Teams, signed webhook, SMS, WhatsApp. Procedure for administrators: `docs/runbooks/configurer-notifications.md`.

**Producers.** Every domain calls `enqueueNotification(tx, { source, event, countryId, projectId?, datasetId?, alertId?, priority?, recipients, payload, dedupeKey?, channels?, forceChannels? })` (`@mdp/db`) inside its transaction. `source`: `workflow`, `alert`, `ingestion`, `report`, `system`. Events (`GATEWAY_EVENTS`): the six workflow events, `alert_raised`, `alert_repeated`, `alert_escalated`, `ingestion_failure`, `report_ready`, and the system events `contact_verification`, `channel_cap_reached`, `channel_test`. Recipients: `{ kind: "user", userId }`, `{ kind: "role", role }` (members of the project), `{ kind: "administrators" }` (country administrators), `{ kind: "email", address }` (external address). Workflow events keep their wrapper `enqueueDatasetNotification()` (visibility rules above). The payload holds a `link` and never respondent data or comment text. The same `dedupeKey` never queues the same (recipient, channel) twice.

**Routing.** Per user and per event, channels follow `notification_preferences` (event x channel, plus `digest`): e-mail is on by default (missing row), SMS and WhatsApp are opt-in and need a verified number with consent. A critical message to a user whose channels are all off goes by e-mail. Teams and webhook destinations receive the events they subscribe to (`settings.events`, optionally `settings.projectIds`).

**Dispatch.** Job `core.notifications.dispatch` (every minute, `apps/worker/core`) runs `escalateAlerts()` then `runNotificationDispatch()`:
- claims due rows (`FOR UPDATE SKIP LOCKED`, status `sending`, 5-minute lease, attempt counted) and commits **before** any network call; the outcome is written by an update fenced on `(status, attempts)`; a row whose lease expired is claimed again (at-least-once delivery);
- only channels with an adapter are claimed: e-mail rows stay queued while `SMTP_HOST` is empty;
- unavailable channel (not configured or disabled, no verified number, user disabled): `cancelled`; quiet hours of the channel: deferred to the end of the window unless `critical` (the deferral is not an attempt); digest rows (`hourly`: next full hour, `daily`: `notification_settings.digest_hour` local time) of the same user and channel due together are sent as one message;
- monthly cap of the channel (`monthly_cap_units`, units = SMS segments or WhatsApp messages x `settings.unitCost`): the message is `cancelled` (`monthly_cap_reached`) and the country administrators get one e-mail per channel and month (`channel_cap_reached`);
- failure: retried after 1, 2, 4, 8 minutes, `failed` after 5 attempts or at once for a permanent error (4xx other than 408/425/429, missing template, refused URL);
- outbound guard (ADR-0022): every HTTP channel (Teams, webhook, Twilio, HTTP JSON, WhatsApp) goes through `createGuardedFetch` of `@mdp/db`: HTTPS only, the host must resolve to public addresses only (unless listed in `OUTBOUND_ALLOWED_PRIVATE_HOSTS`), redirects are never followed. A refusal or a 3xx answer is a permanent failure with error `outbound_refused (<reason>)` (`private_address`, `dns_failed`, `insecure_scheme`, `redirect`…); configure the provider's final URL;
- fallback of **critical** messages to a user: `whatsapp → sms → email`, the next usable channel, once (`fallback_of` links the rows); not when the user already gets the event on that channel;
- provider statuses (WhatsApp webhook, Twilio callback) are stored in `notification_deliveries` and `provider_status`; a `failed`/`undelivered` critical message also falls back.

Escalation: a `critical` alert still `open` `escalation_minutes` after it was raised is escalated once to the project managers (`alert_escalated`, critical; `alerts.escalated_at`; history event `escalated`). Off when the country setting is empty, and for projects with `settings.analytics.evaluateAlerts = false` (demonstration).

**Acknowledgement links.** An alert message to a user carries `APP_BASE_URL/a/<token>`: 32 random bytes, only the SHA-256 is stored (`notification_ack_tokens`), bound to the user, single-use, valid 72 hours. The page asks the logged-in user to confirm; a GET never acknowledges. External addresses get the plain alert link.

| Method and path | Rights | Notes |
|---|---|---|
| `GET /notification-preferences` | session | `{ items: [{ event, channel: "email"\|"sms"\|"whatsapp", enabled, digest: "immediate"\|"hourly"\|"daily" }] }`, full matrix for the caller's events (`PREFERENCE_EVENTS`) |
| `PUT /notification-preferences` `{ preferences: [{ event, channel?, enabled, digest? }] }` | session | Upsert (an omitted `digest` keeps the stored one), returns the full matrix, audited `notification_preferences.update`. The historical body `{ event, channel: "email", enabled }` is still valid |
| `GET /me/contacts` | session | `{ items: [{ channel: "sms"\|"whatsapp", hint, verified, verifiedAt, consentAt, consentSource, revokedAt, pendingVerification }] }`; never the number |
| `POST /me/contacts` `{ channel, phone, consent: true }` | session | E.164 after normalisation (`+261 32 …`, `00261…` accepted), stored encrypted; sends a 6-digit code on the channel (10 min, 5 attempts; 5 codes per hour). `422 invalid_phone`, `429`. Audited `notification_contact.add` (hint only) |
| `POST /me/contacts/:channel/verify` `{ code }` | session | `422` with message `invalid_code` (`details.remaining`), `code_expired`, `too_many_attempts`, `code_required`. Audited `notification_contact.verify` |
| `POST /me/contacts/:channel/resend` | session | New code, at most one per minute |
| `POST /me/contacts/:channel/revoke` | session | Consent withdrawn: number erased, dates kept, queued messages on the channel cancelled. Audited `notification_contact.revoke` |
| `DELETE /me/contacts/:channel` | session | Row deleted. Audited `notification_contact.delete` |
| `GET /notifications/ack?token=` | session | `{ alertId, status }` or `{ error: "invalid_link"\|"link_expired"\|"link_used"\|"other_user" }`; reads only |
| `POST /notifications/ack` `{ token, note? }` | session + `data:comment` on the project | Acknowledges the alert if still `open` (`{ alertId, acknowledged }`), consumes the link; `alert_events` `acknowledged` with `data.via = "link"`, audited `alert.acknowledge`. `404 invalid_link`, `409 link_expired`/`link_used`/`other_user` |
| `GET /notifications/channels` | `settings:manage` | Channels of the caller's country: `{ id, channel, provider, name, enabled, settings, secrets: { name: hint }, monthlyCapUnits, quietHours, usage: { monthStart, units, messages }, updatedAt }` |
| `POST /notifications/channels` `{ provider, name, enabled?, settings, secrets?, monthlyCapUnits?, quietHours? }` | `settings:manage` | Providers: `teams_workflow` (secret `url`), `webhook_hmac` (`settings.url`, secret `signingSecret`), `twilio` (`accountSid`, `from` or `messagingServiceSid`, `baseUrl`, `unitCost`, `statusCallback`; secret `authToken`), `http_json` (`url`, `method`, `headers` — `host`, `cookie` and `x-forwarded-*` refused at send time, error `http_json_forbidden_header:<name>` —, `bodyTemplate`, `from`, `messageIdPath`, `unitCost`; secret `secret`), `befiana` (`baseUrl`, default `https://api.befiana.cloud`, `unitCost`; secret `apiKey`; Madagascar numbers only, otherwise the delivery fails with `befiana_unsupported_number`), `meta_cloud` (`apiVersion`, `phoneNumberId`, `templates: { <event>: { name, language, params, codeButton } }`, `unitCost`; secrets `accessToken`, `appSecret`, `verifyToken`). Enabling without the secrets: `422 credentials_required`. One enabled SMS and one enabled WhatsApp provider per country (`409`). Audited `notification_channel.create` (secret names only) |
| `PATCH /notifications/channels/:id` | `settings:manage` | Omitted secret kept, `null` removes it. A new endpoint origin without new secrets: `422 credentials_required` (the old secrets are never sent to a new host). Audited `notification_channel.update` |
| `DELETE /notifications/channels/:id` | `settings:manage` | Queued messages of the destination cancelled. Audited `notification_channel.delete` |
| `POST /notifications/channels/:id/test` | `settings:manage` | `202 { queued }`: to the caller's verified number (SMS, WhatsApp; `409 no_verified_contact`) or to the Teams/webhook destination; `409 channel_disabled`. Audited `notification_channel.test` |
| `POST /notifications/test-email` | `settings:manage` | `202`: test e-mail to the caller |
| `GET`/`PUT /notifications/settings` `{ escalationMinutes: 5..10080 \| null, digestHour: 0..23, timezone }` | `settings:manage` | Country settings (GET adds `smtpConfigured`). Audited `notification_settings.update` |
| `GET /notifications/deliveries?status&channel&source&limit&offset` | `settings:manage` | Delivery log of the country: `{ id, createdAt, source, event, channel, priority, status, attempts, recipient (user name, "external" or destination name), sentAt, providerStatus, costUnits, error }`; no payload, no address, no number |
| `GET`/`POST /notifications/webhooks/whatsapp/:channelId` | none (Meta) | GET: `hub.mode=subscribe` + `hub.verify_token` → `hub.challenge`. POST: `X-Hub-Signature-256` (App secret) required (`401`), statuses only |
| `POST /notifications/webhooks/twilio/:channelId` | none (Twilio) | `X-Twilio-Signature` checked against `APP_BASE_URL` + path (`401`); `MessageSid`/`MessageStatus` recorded |

Outgoing generic webhook: `POST` JSON `{ id, event, source, priority, title, text, link, occurredAt, items? }`, headers `X-MDP-Event`, `X-MDP-Timestamp`, `X-MDP-Signature: sha256=<hex HMAC-SHA256(secret, "<timestamp>.<body>")>`; receivers check it with `verifyWebhookSignature()` semantics (5-minute tolerance).

E-mail uses the server SMTP configuration (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`, `SMTP_SECURE`), one client for every message (the second client of the analytics domain is gone). The ingestion domain still writes its failure alerts to the pg-boss queue `notifications.email`; the core worker turns each job into gateway rows (`source: "ingestion"`; an address that belongs to an active user of the country becomes that user), idempotent per job.

## Audit actions recorded

`dataset.create`, `dataset.submissions_attach`, `dataset.transition` (previous `{state, version}`, new `{state, version, reason, trigger}`; `trigger`: `transition`, `post_validation_correction`, `source_change`, `regional_decision` with `externalReference` and `decidedAt`), `dataset.regional_decision` (`{state, decision, externalReference, decidedAt, reason, mode}`), `dataset.regional_export` (`{state, records, total, mode}`), `dataset.record_corrected`, `dataset.snapshot`, `dataset.reopened`, `dataset.source_changed` (see Frozen datasets), on submissions (entity `submission`, actor null): `submission.revised` (previous `{superseded: [{id, payloadSha256}]}`, new `{id, payloadSha256, formId, rootUuid, koboId, datasetId, source}`), `submission.deleted_in_kobo` and `submission.restored_in_kobo` (`{deletedInKobo, formId, koboUuid, source}`), `comment.create`, `comment.resolve`, `comment.reopen`, `workflow.config_update`, `notification_preferences.update`, `notification_contact.add|verify|revoke|delete` (entity `user`, hint only, never the number), `notification_channel.create|update|delete|test` (secret names only), `notification_settings.update`, `alert.acknowledge` (from a link: `via: "link"`). Automatic batching: `dataset.auto_create` (new `{code, state, periodLabel, periodStart, periodEnd, split, rule: {period, splitBy, timezone}, followUpOf, trigger: "schedule"|"manual"}`), `dataset.auto_attach` (`{attached, rule, trigger}`), `dataset.auto_followup` on the closed batch (`{followUpId, followUpCode, attached, closedState, trigger}`), `dataset_batching.rule_update` (entity `dataset_batching_rule`, id = project id, previous and new rule). The actor is null for the scheduled job (history: "Système"). Dataset events have `entity_type = "dataset"`, `entity_id = dataset id`; read them with `GET /datasets/:id/history` (any viewer of the dataset; items carry `details` = new value) or `GET /audit` (project manager). A batch created in `provisional` by the rule shows no "derived" history entry: its creation event gives the initial state.

## Database

Migrations `0002_datasets` (datasets, dataset_submissions), `0003_comments` (comments, immutability trigger), `0004_workflow_config`, `0082_workflow_three_levels` (ADR-0025: role `regional_reviewer` and state `regional_review` added to the `CHECK` constraints of `memberships`, `datasets`, `analytics_feed_observations`, `indicator_aggregates`; event `dataset_awaiting_regional_review` in `notification_preferences`; `workflow_configs.levels`, `four_eyes`, `regional_mode`, `reports_require_validated`; existing projects get a two-level row), `0005_notifications` (notification_preferences, notification_outbox), `0077_notification_gateway` (see docs/decisions/0021-passerelle-de-notifications.md: outbox extended with `source`, `priority`, `dedupe_key`, nullable `user_id` + `recipient_contact`, lease and provider status; `notification_channels`, `notification_settings`, `user_contacts`, `notification_deliveries`, `notification_ack_tokens`; `alerts.escalated_at`; `alert_notifications` read-only), `0072_dataset_batching` (`datasets.batch_key`, `datasets.batch_seq`, unique per project on both when set; `dataset_batching_rules`), `0075_data_trust` (`datasets.frozen_at`, `composition_sha256`, `changed_after_validation_at`; `dataset_snapshots`; function `dataset_composition`; backfill snapshot `trigger = 'backfill'` of the datasets validated or published at migration time). `dataset_submissions.submission_id` and `comments.submission_id` have no foreign key to `submissions` (see report).
