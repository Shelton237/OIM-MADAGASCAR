# API Core: disclaimer and periods

Owner: `backend-core`. Conventions (session cookie, CSRF, errors) as in `docs/api/users.md`. Base path `/api/core`. Both routes answer `401 unauthenticated` without a session.

## `GET /settings/disclaimer`
Any signed-in user. Provisional-data disclaimer of the user's country (R-VW-1): `{ "text": { "fr": string, "en": string } }`. When nothing is configured, or a locale is empty, the default wording is returned:
- fr: « Provisoire. Les chiffres proviennent directement de la collecte terrain et restent soumis à révision. »
- en: "Provisional. Figures come directly from field collection and remain subject to revision."

## `PUT /settings/disclaimer`
Administrator only (`settings:manage`, otherwise `403`). Body `{ "text": { "fr"?: string, "en"?: string } }` (at least one locale, 1000 characters max, `422` otherwise). Only the given locales change; an empty string restores the default. Returns the same shape as GET. Stored in `settings` under key `disclaimer.text` (per country); audited as `settings.disclaimer.update` with previous and new values.

## `GET /periods?projectId=`
Rounds of a project: `{ "items": [{ "id", "label", "from", "to", "status" }] }` (`from`/`to` are ISO dates, `status` is `planned | ongoing | closed | published`). Requires read access to the project (`404` otherwise, so ids cannot be probed). The shell displays `label` as is.

Source: `projects.settings.rounds`, an array of the same objects. Invalid entries are ignored; a project without the key returns `items: []`. The demo project stores `[{ id: "round-1", label: "Round 1 · 2 mars-2 juin 2026 · publié", from: "2026-03-02", to: "2026-06-02", status: "published" }]` (written by `packages/db/scripts/demo/seed.ts`). The demo project also stores a second, ongoing round `{ id: "round-2", label: "Round 2 · Mahajanga, Boeny · juin", from: "2026-05-04", to: "2026-06-30", status: "ongoing" }` (the screen shows it as provisional). Real projects set the key through project settings.

## `PATCH /projects/{id}`
Body: any of `name` (1-200), `description` (text or `null`), `status` (`active` | `archived`). Permission `project:update` on the project; `404` when the caller cannot read it. Returns the project. The `code` is the stable identifier and cannot be changed. **There is no `DELETE`**: a project is archived, which keeps its forms, data, members and history, and restored with `status: "active"`. Audit: `project.update`, `project.archive`, `project.restore` (previous and new values); a request that changes nothing writes nothing.

## `GET /projects/{id}/rounds` · `POST /projects/{id}/rounds`
`GET` returns `{ items }`, the same list as `GET /periods?projectId=`. `POST` creates a round when the body has no `id` (`201`; the application assigns `round-1`, `round-2`…) and updates the round whose `id` is given (`200`, `404` for an unknown id). Body: `label` (1-200, unique in the project, case-insensitive: `409` otherwise), `from` and `to` (ISO days, `from` ≤ `to`), `status` (`planned` | `ongoing` | `closed` | `published`). Permission `project:update`. Rounds are not deleted: a finished round is closed or published, so that past reports stay explainable. Audit: `project.round.create`, `project.round.update`. Storage is unchanged (`projects.settings.rounds`): no migration.

## Retention of personal data (ADR-0022)

Administrators only (`settings:manage`), otherwise `403`. Runbook: `docs/runbooks/suppression-et-droit-acces.md`.

| Method and path | Result |
|---|---|
| `GET /retention` | `{ defaults, items: [{ projectId, projectName, policy, isDefault, updatedAt }] }` for every project of the country. `policy` = `{ supersededPayloadDays (1-3650, default 180), rawPayloadMonths (1-240 or null = keep), aiLogDays (1-3650, default 365), notificationDays (1-3650, default 90) }`. `defaults` are the deployment defaults: `rawPayloadMonths` comes from `RETENTION_RAW_PAYLOAD_MONTHS_DEFAULT` (24 unless set; `0` gives `null`, ADR-0027). **`isDefault: true` means no policy has been saved for the project: the purge applies `defaults` and the data controller still has to confirm them** (the console shows a warning banner until a policy is saved) |
| `PUT /retention` `{ projectId, supersededPayloadDays?, rawPayloadMonths?, aiLogDays?, notificationDays? }` | The saved `ProjectRetention`. Fields left out keep their value. Audited `retention.policy.update` (previous and new values). Another country's project: `404` |
| `GET /retention/submissions?koboUuid=` or `?koboId=` | `{ items: [{ id, koboUuid, koboId, rootUuid, formId, formName, projectId, submittedAt, live, payloadPurgedAt, payloadPurgeKind: null\|"minimised"\|"erased" }] }`: every stored revision of one KoBo submission (by `_uuid`, root or replaced uuid, or `_id`). Metadata only, never the payload. Exactly one parameter, otherwise `422` |
| `POST /retention/submissions` `{ koboUuid \| koboId, reason (3-300) }` | `{ erased, submissions }`. Erases the raw payload (`{}`), enumerator name, coordinates and attachment references of every revision, and any waiting webhook body. Irreversible. Audited `retention.erase_submission` with the reason (never the content). Nothing matches: `404` |

The worker purges every night (`core.retention.purge`, 03:23 UTC or `RETENTION_PURGE_CRON`) with the policy of each project, or the deployment defaults for a project without one, and writes one audit event `retention.purge` with the counts `{ supersededErased, minimised, minimisedByDefault, projectsOnDefaults, aiLogsDeleted, notificationsDeleted, alertNotificationsDeleted, inboxDeleted }` and the `defaults` that applied. Webhook bodies past `INBOX_FALLBACK_TTL_HOURS` (48 h by default) are also swept every hour by the ingestion worker (`ingestion.inbox-purge`).
