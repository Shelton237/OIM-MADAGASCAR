# API Core: users, roles, authentication, audit

Owner: `backend-core`. Requirements: R-AC-1 to R-AC-5, R-NF-10 to R-NF-12, R-NF-16, R-NF-23.
Implementation: route handlers in `apps/web/app/api/(core)/core/`, services in `packages/db/src/`, schemas and permission matrix in `packages/shared/src/`.

## Conventions

- Base path `/api/core`. JSON in, JSON out (`content-type: application/json`), responses are `cache-control: no-store`.
- Authentication: opaque session cookie `mdp_session` (HttpOnly, SameSite=Lax, Secure when `APP_BASE_URL` is https). Only a SHA-256 hash of the token is stored.
- CSRF: every `POST/PUT/PATCH/DELETE` must come from the application origin (`Origin` or `Sec-Fetch-Site` check against `APP_BASE_URL` and the request origin); otherwise `403 forbidden`.
- Every response carries `x-request-id` (reused from the request header if present); the same id is stored in the audit event.
- Errors: `{ "error": { "code": string, "message": string, "details"?: any } }`.

| HTTP | `code` | Meaning |
|---|---|---|
| 401 | `unauthenticated` | No valid session (missing, expired idle/absolute, revoked, user disabled) |
| 401 | `invalid_credentials` | Login failed. Same message for unknown account, wrong password, disabled and locked accounts (no enumeration) |
| 403 | `forbidden` | Authenticated but not allowed |
| 403 | `password_change_required` | Session must first call `POST /auth/change-password` |
| 403 | `mfa_required` | Second factor pending (MFA-ready gate; the factor itself is not implemented) |
| 404 | `not_found` | Also returned for projects the caller cannot read, so ids cannot be probed |
| 409 | `conflict`, `last_administrator` | Duplicate e-mail/grant, self-disable, last active administrator |
| 422 | `validation_failed`, `weak_password` | Invalid input; `details.issues` lists violated password rules (`too_short`, `no_upper`, `no_lower`, `no_digit`, `no_symbol`, `contains_identity`, `too_long`) |
| 429 | `rate_limited` | Login rate limit; `Retry-After` header in seconds |
| 501 | `not_implemented` | `POST /auth/mfa/verify` |

Schemas: `packages/shared/src/schemas.ts` (zod; import from `@mdp/shared`).

## Roles and permissions

Roles: `country_analyst`, `hq_reviewer`, `regional_reviewer`, `project_manager` (granted per project) and `administrator` (platform-wide, stored as a membership with `projectId = null`).
A user's rights on a project are the **union** of the roles granted on that project; nothing is inherited across projects (R-AC-1, R-AC-2). Country analysts and project managers only act on projects of their own country; HQ and regional reviewers are not country-bound.

`regional_reviewer` (ADR-0025) is the regional DTM team of the three-level validation circuit: it reads and comments like the HQ reviewer and holds `dataset:transition`; the transition it may perform (`regional_review -> validated | rejected`) comes from the workflow configuration (`docs/api/workflow.md`).

Single server-side check for every agent: `can(user, action, project?)` from `@mdp/shared` (matrix in `packages/shared/src/permissions.ts`), wrapped for routes by `requirePermission(user, action, project)` from `@mdp/db/http`. Default deny. Use `accessibleProjectIds(user, action)` to filter list queries.

| Action | analyst | reviewer (HQ) | regional reviewer | manager | admin |
|---|---|---|---|---|---|
| `project:read`, `data:read` | yes | yes | yes | yes | yes |
| `data:edit`, `report:draft`, `report:publish` | yes | no | no | no | yes |
| `data:comment` | yes | yes | yes | yes | yes |
| `data:validate` | no | yes | yes | no | yes |
| `dataset:transition`, `comment:write`, `comment:resolve` | yes | yes | yes | yes | yes |
| `dataset:manage` | yes | no | no | yes | yes |
| `dashboard:build`, `export:run` | yes | no | no | yes (export and dashboards) | yes |
| `project:update`, `project:manage_members`, `threshold:manage`, `form:map`, `audit:read` (project), `workflow:configure` | no | no | no | yes | yes |
| Global: `project:create`, `user:manage`, `settings:manage`, `connector:manage`, `audit:read_all` | no | no | no | no | yes |

`settings:manage` also covers Administration › Notifications (channels, secrets, caps, escalation, delivery log; `docs/api/workflow.md` "Notification gateway"). Every authenticated user manages only their own notification preferences and phone contacts (`/notification-preferences`, `/me/contacts`); nobody, administrators included, can read or set another user's number.

Helpers for other agents (`@mdp/db/http`): `route()` (error mapping, CSRF, request id), `requireSession(req, db)`, `requirePermission()`, `contextFor()`, `parseBody()`, `parseQuery()`, `json()`. Audit from any module: `recordAudit(tx, {...})` from `@mdp/db`, in the same transaction as the change.

## Authentication

### `POST /auth/login`
Body `{ "email", "password" }`. `200` sets the session cookie and returns `{ user, mustChangePassword, mfaRequired, expiresAt }`.
Rate limited per account and per client IP (`LOGIN_RATE_LIMIT_MAX` attempts per `LOGIN_RATE_LIMIT_WINDOW_SECONDS`, counters in PostgreSQL). Account lockout after `lockoutThreshold` consecutive failures for `lockoutMinutes` (see policy); while locked even the correct password is refused. Passwords are hashed with Argon2id.

### `POST /auth/logout` and `GET /auth/me`
`me` returns `{ user: { id, email, name, locale, countryId, mustChangePassword, mfaEnabled, memberships[] }, mfaVerified, expiresAt }`.

### `POST /auth/change-password`
Body `{ currentPassword, newPassword }`. Enforces the password policy, clears `mustChangePassword`, revokes the user's other sessions.

### `POST /auth/mfa/verify`
Always `501`. The schema (`users.mfa_enabled`, `users.mfa_secret_encrypted`, `sessions.mfa_verified_at`) and the session gate (`mfa_required`) exist so TOTP/WebAuthn can be added without migration of the session model.

### `GET|PUT /settings/auth` (administrator)
Password, lockout and session policy of the administrator's country (R-AC-4, R-AC-5). `PUT` takes any subset, returns the full policy, and is audited with previous and new values.

| Field | Default | Meaning |
|---|---|---|
| `passwordMinLength` | 12 | 8 to 128 |
| `passwordRequireUpper/Lower/Digit/Symbol` | true | character classes |
| `passwordMaxAgeDays` | 0 | 0 = no expiry; otherwise the next login forces a change |
| `lockoutThreshold` / `lockoutMinutes` | 5 / 15 | consecutive failures / lock duration |
| `sessionIdleMinutes` / `sessionAbsoluteHours` | 30 / 12 | sliding idle timeout / hard limit |
| `mfaRequired` | false | reserved |

External identity providers (Entra ID, OIDC, SAML) plug in by creating the same `sessions` row after their own callback; `users.auth_provider` and `users.external_id` are already in the schema (R-AC-4, open question Q13).

## Users (administrator only, `user:manage`)

User object: `{ id, countryId, email, name, locale ("fr"|"en"), status ("active"|"disabled"), authProvider, mustChangePassword, mfaEnabled, lastLoginAt, lockedUntil, failedLoginCount, createdAt, updatedAt }`. The password hash and MFA secret are never returned.

| Method and path | Body / query | Result |
|---|---|---|
| `GET /users` | `q` (name or e-mail), `status`, `projectId`, `limit` (1-200, default 50), `offset` | `{ items: (User & { memberships[] })[], total }` |
| `POST /users` | `{ email, name, countryId?, locale?, password?, mustChangePassword? }` | `201 { user, generatedPassword? }`. Without `password` the server generates one that meets the policy and returns it **once** |
| `GET /users/:id` | none | User with `memberships[]` (a user may read their own record) |
| `PATCH /users/:id` | any of `name`, `email`, `locale`, `countryId`, `status` | Updated user. `status: "disabled"` deactivates the account and revokes its sessions; there is no `DELETE`. Cannot disable yourself or the last active administrator |
| `POST /users/:id/password-reset` | `{ password?, mustChangePassword? }` (body optional) | `{ generatedPassword? }`. Sets a new password, forces change at next login (default), clears lockout, revokes sessions |

## Memberships

Membership: `{ id, userId, projectId (null for administrator), role, grantedBy, createdAt }`.

| Method and path | Who | Notes |
|---|---|---|
| `GET /users/:id/memberships` | administrator or the user | `{ items }` |
| `POST /users/:id/memberships` body `{ role, projectId }` | administrator, or `project_manager` of that project (`project:manage_members`) | `201`. `projectId` required for project roles, forbidden for `administrator`; only administrators grant `administrator`. Duplicate grant: `409` |
| `DELETE /memberships/:id` | same rule as grant | Cannot revoke your own administrator role or the last administrator |
| `GET /projects/:id/members` | administrator or project manager of the project | `{ items: (Membership & { email, name, status })[] }` |

## Projects

| Method and path | Who | Notes |
|---|---|---|
| `GET /projects` | any user | Only projects the caller may read (administrators: all) |
| `POST /projects` body `{ code, name, description?, countryId? }` | administrator | `201`. `countryId` defaults to `DEFAULT_COUNTRY_CODE` (Madagascar). `code` unique per country |
| `GET /projects/:id` | `project:read` | `404` otherwise |

## Audit log (R-AC-3, R-NF-16)

`GET /audit?projectId&actorId&entityType&entityId&action&from&to&limit&offset&format=json|csv`

- Without `projectId`: `audit:read_all` (administrator). With `projectId`: `audit:read` on that project.
- `format=csv` downloads the filtered events (formula-injection safe) and is itself audited as `audit.export`.
- Event: `{ id, occurredAt, countryId, projectId, actorId, actorEmail, action, entityType, entityId, previousValue, newValue, ip, requestId }`. `previousValue`/`newValue` never contain credentials (keys such as password, hash, token, secret are dropped before writing).
- **Append-only**: the route exports `GET` only (`PUT/PATCH/DELETE` answer `405`), the service layer has no update/delete function, and PostgreSQL triggers reject `UPDATE`, `DELETE` and `TRUNCATE` on `audit_events` (SQLSTATE `23001`).

Actions recorded by this module: `user.create`, `user.update`, `user.disable`, `user.enable`, `user.password_reset`, `membership.grant`, `membership.revoke`, `project.create`, `settings.auth_policy.update`, `auth.login`, `auth.login_failed`, `auth.account_locked`, `auth.logout`, `auth.password_change`, `audit.export`.

## CSP violation reports

`POST /api/core/csp-report` (ADR-0026): receiver for browser `report-uri` / `report-to` reports. No session, no CSRF check, no body echoed. Accepts `application/csp-report` (`{ "csp-report": {...} }`) and `application/reports+json` (array of `{ type: "csp-violation", body }`); body read as a stream and capped at 16 KiB (`413`), at most 20 reports per request, `429 rate_limited` with `Retry-After` beyond `CSP_REPORT_RATE_LIMIT_MAX` per client address and minute. Always `204` otherwise, even for unparseable input. Logged per report (`msg: "csp_violation"`): directive, blocked origin + path, document path, source file, line, disposition; never the policy text, a script sample or a query string.

## Health

`GET /api/health` (no authentication, no sensitive data): `200 { status: "ok", checks: { database: "up" }, time }`, or `503` with `status: "degraded"` when the database does not answer within 2 s.

## Database

Migrations: `packages/db/migrations/NNNN_name.{up,down}.sql`, applied by `pnpm db:migrate`, reverted by `pnpm db:rollback [steps]`. Current set: `0001_core_identity` (countries, projects, users, memberships, sessions, settings, rate_limits, audit_events). The country dimension is on `projects`, `users`, `settings` and `audit_events`; Madagascar (`MG`) is inserted by the migration.

Not yet in the schema (later tickets of BE-02): forms, submissions (partitioned), datasets, locations, indicators, comments, export jobs.
