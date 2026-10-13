# API Core: validation workflow, comments, notifications

Owner: `backend-core`. Requirements: R-VW-1 to R-VW-6, R-AC-3, R-NF-11. Design: `docs/design/04-validation.md`.
Conventions (session cookie, CSRF, error format, `x-request-id`) are those of `docs/api/users.md`. Base path `/api/core`.
Schemas: `packages/shared/src/workflow.ts` (zod, import from `@mdp/shared`). Services: `packages/db/src/{datasets,workflow,workflow-config,comments,notifications}.ts`.

## States and default transitions

States (`DatasetState`): `ingested`, `provisional`, `under_review`, `validated`, `published`, `rejected` (Rejected / Quarantined).

| From | To | Roles (default) | Reason |
|---|---|---|---|
| ingested | provisional | country_analyst | no |
| provisional | under_review | country_analyst | no |
| under_review | validated | hq_reviewer | no |
| under_review | rejected | hq_reviewer | required |
| rejected | provisional | country_analyst | no |
| validated | published | project_manager | no |
| validated, published | under_review | country_analyst, hq_reviewer, project_manager | required (reopen, R-VW-5) |

The administrator is not in the default rules (separation of duties); a project can add `administrator` to a rule (delegation). Roles are additive on the project. Transitions and roles are configurable per project (below).

Visibility (SRS 6.2): `ingested` analyst only; `provisional`, `under_review`, `rejected` analyst and reviewer; `validated`, `published` also project manager; administrator sees all. A dataset in a state the caller cannot see answers `404 not_found`, exactly like an unknown id.

Exportable states (R-VW-4): default `validated` and `published`, configurable per project. Reusable from code: `isExportableState(state, config)` (`@mdp/shared`), `getExportableStates`, `isDatasetExportable`, `listExportableDatasetIds`, `listExportableSubmissionIds(db, projectId)` (`@mdp/db`). Submissions without a dataset are never exportable.

## Permissions (added to `can()`)

`dataset:manage` (analyst, manager), `dataset:transition` (analyst, reviewer, manager), `comment:write` (analyst, reviewer, manager), `comment:resolve` (same; the author of a thread may also resolve it), `workflow:configure` (manager). Administrators hold all. The role required for each transition comes from the workflow configuration, not from the matrix. Automatic batching: reading the rule and the unbatched count and "Regrouper maintenant" need `dataset:manage`; changing the rule needs `workflow:configure`.

## Errors specific to this module

| HTTP | `code` | Meaning |
|---|---|---|
| 409 | `invalid_transition` | `from -> to` is not configured for the project (also: adding records to a validated/published dataset) |
| 403 | `forbidden` | The caller holds no role allowed for this transition |
| 422 | `validation_failed` | Reason missing, unknown mention, record not in dataset, invalid configuration |
| 409 | `conflict` | `details.reason` is `version_mismatch` (with `currentVersion`) or `unresolved_threads` (with `count`) |

## Datasets

Dataset: `{ id, countryId, projectId, projectName, code, name, periodLabel, periodStart, periodEnd, state, provisional, version, note, submissionCount, lastAction: { label, at, actor } | null, stateChangedAt, createdAt }`. `provisional` is true until the state is validated or published (display the disclaimer, R-VW-1). `version` increases on every state change.

| Method and path | Who | Result |
|---|---|---|
| `GET /datasets?projectId&state&q&limit&offset` | any member (visible states only) | `{ items: Dataset[], total }` |
| `POST /datasets` `{ projectId, code, name?, periodLabel?, periodStart?, periodEnd?, note? }` | `dataset:manage` | `201 Dataset` (state `ingested`); `409` duplicate `code` in the project |
| `GET /datasets/summary?projectId` | any member | `{ states: [{ state, datasets, submissions }], avgDaysIngestToPublish: number \| null }` for the visible states; the average comes from audit events and is null without publication |
| `GET /datasets/:id` | visible dataset | Dataset + `allowedTransitions: [{ to, requireReason }]` (computed for the caller), `blockers: [{ code: "unresolved_threads", count }]`, `exportable` |
| `POST /datasets/:id/transitions` `{ to, reason?, expectedVersion? }` | `dataset:transition` + role of the rule | Updated detail. `expectedVersion` gives optimistic concurrency |
| `POST /datasets/:id/submissions` `{ submissionIds: uuid[] }` | `dataset:manage` | `201 { attached, alreadyLinked[] }`; a submission belongs to one dataset |
| `GET /datasets/:id/records?limit&offset` | visible dataset | `{ items: [{ submissionId, commentCount, openThreads }], total }`; ids only, no respondent identity (R-NF-13) |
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

## Comments (R-VW-2)

Thread: `{ id, threadId, level: "dataset"|"record"|"field", submissionId, fieldName, author: { id, name, roles }, body, mentions[], createdAt, resolved, resolvedAt, resolvedBy, replies: Comment[] }`. Replies: `{ id, parentId, author, body, mentions, createdAt }`. Threads have one level of replies.

| Method and path | Who | Notes |
|---|---|---|
| `GET /datasets/:id/comments?level&submissionId&resolved=true\|false` | visible dataset | `{ items: Thread[] }`, oldest first |
| `POST /datasets/:id/comments` `{ body, level?, submissionId?, fieldName?, parentId?, mentions?: uuid[] }` | `comment:write` | `201`. `record` needs `submissionId`, `field` also `fieldName`; the record must belong to the dataset. A reply (`parentId` = thread root) inherits the target. Mentions must be project members who can see the dataset |
| `POST /comments/:id/resolve` `{ resolved?: boolean }` (default true) | `comment:resolve` or thread author | Resolves or reopens a thread root; idempotent |

Comments are immutable: no edit and no delete API, and a database trigger rejects both (only the resolution columns change). Comments are allowed in every state visible to the caller (deviation from the design sheet, which locks Published/Rejected: see report).

## Workflow configuration (R-VW-3, R-VW-4)

`GET /projects/:id/workflow` (any member) returns `{ projectId, isDefault, transitions: [{ from, to, roles[], requireReason }], exportableStates[], blockOnOpenThreads }`.
`PUT /projects/:id/workflow` (`workflow:configure`) replaces it (same body; validated: no duplicate `from>to`, no `from = to`, `ingested` is initial). Audited as `workflow.config_update` with previous and new values. A project without configuration uses the defaults above. The reopen after a post-validation correction is not affected by the configuration.

## Notifications (R-VW-6)

Events: `dataset_awaiting_review` (to `under_review`; reviewers), `comment_added` (new thread: project members who can see the dataset; reply: thread participants; mentioned users always), `dataset_validated` and `dataset_rejected` (analysts and managers). The author of the action is never notified, and nobody who cannot see the dataset in its current state.

| Method and path | Notes |
|---|---|
| `GET /notification-preferences` | `{ items: [{ event, channel, enabled }] }` for the caller; a missing row means enabled |
| `PUT /notification-preferences` `{ preferences: [{ event, channel?: "email", enabled }] }` | Upsert, returns the full matrix, audited `notification_preferences.update` |

Delivery: rows are inserted in `notification_outbox` in the transaction of the change. The worker job `core.notifications.dispatch` (pg-boss, every minute, `apps/worker/core`) sends them through the channel senders (`NotificationSender` in `@mdp/shared`). Email uses SMTP (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, optional `SMTP_FROM`, `SMTP_SECURE`); without `SMTP_HOST` messages stay queued. Failures are retried with backoff (1, 2, 4, 8 minutes), then marked `failed`. Messages hold a deep link `APP_BASE_URL/validation?lot=<id>` and no comment text. Adding WhatsApp means a new `NotificationSender` and a value in `WORKFLOW_CHANNELS`.

## Audit actions recorded

`dataset.create`, `dataset.submissions_attach`, `dataset.transition` (previous `{state, version}`, new `{state, version, reason, trigger}`), `dataset.record_corrected`, `comment.create`, `comment.resolve`, `comment.reopen`, `workflow.config_update`, `notification_preferences.update`. Automatic batching: `dataset.auto_create` (new `{code, state, periodLabel, periodStart, periodEnd, split, rule: {period, splitBy, timezone}, followUpOf, trigger: "schedule"|"manual"}`), `dataset.auto_attach` (`{attached, rule, trigger}`), `dataset.auto_followup` on the closed batch (`{followUpId, followUpCode, attached, closedState, trigger}`), `dataset_batching.rule_update` (entity `dataset_batching_rule`, id = project id, previous and new rule). The actor is null for the scheduled job (history: "Système"). Dataset events have `entity_type = "dataset"`, `entity_id = dataset id`; read them with `GET /datasets/:id/history` (any viewer of the dataset; items carry `details` = new value) or `GET /audit` (project manager). A batch created in `provisional` by the rule shows no "derived" history entry: its creation event gives the initial state.

## Database

Migrations `0002_datasets` (datasets, dataset_submissions), `0003_comments` (comments, immutability trigger), `0004_workflow_config`, `0005_notifications` (notification_preferences, notification_outbox), `0072_dataset_batching` (`datasets.batch_key`, `datasets.batch_seq`, unique per project on both when set; `dataset_batching_rules`). `dataset_submissions.submission_id` and `comments.submission_id` have no foreign key to `submissions` (see report).
