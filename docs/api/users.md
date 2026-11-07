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
| 403 | `mfa_required` | Password accepted, second factor pending: only `POST /auth/mfa/verify`, `GET /auth/me` and `POST /auth/logout` accept the session |
| 403 | `mfa_enrolment_required` | The role requires a second factor and the grace period is over: only the `/auth/mfa*` enrolment routes, `me`, `logout` and `change-password` accept the session (`details.graceEndsAt`) |
| 401 | `invalid_mfa_code` | Wrong, expired or already used TOTP or recovery code |
| 404 | `not_found` | Also returned for projects the caller cannot read, so ids cannot be probed |
| 409 | `conflict`, `last_administrator` | Duplicate e-mail/grant, self-disable, last active administrator |
| 422 | `validation_failed`, `weak_password` | Invalid input; `details.issues` lists violated password rules (`too_short`, `no_upper`, `no_lower`, `no_digit`, `no_symbol`, `contains_identity`, `too_long`) |
| 429 | `rate_limited` | Login or second-factor rate limit; `Retry-After` header in seconds |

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
Body `{ "email", "password" }`. `200` sets the session cookie and returns `{ user, mustChangePassword, mfaRequired, mfaObligation, method, expiresAt }`.
Rate limited per account and per client IP (`LOGIN_RATE_LIMIT_MAX` attempts per `LOGIN_RATE_LIMIT_WINDOW_SECONDS`, counters in PostgreSQL). Account lockout after `lockoutThreshold` consecutive failures for `lockoutMinutes` (see policy); while locked even the correct password is refused. Passwords are hashed with Argon2id.

- `mfaRequired: true`: a second factor is enrolled and the `mdp_device` cookie did not match a trusted device. The session is **pending** (`MFA_PENDING_SESSION_MINUTES` = 5 minutes, no right at all): call `POST /auth/mfa/verify`. The interface shows `/login/mfa`.
- `mfaObligation`: `{ status: "none" }`, `{ status: "grace", graceEndsAt }` or `{ status: "blocked", graceEndsAt }` (see "Second factor" below).
- `method`: how the first factor was checked, `"password"` today (`"oidc"` reserved for an identity provider).

### `POST /auth/logout` and `GET /auth/me`
`me` returns `{ user: { id, email, name, locale, countryId, mustChangePassword, mfaEnabled, memberships[] }, mfaVerified, mfaObligation, expiresAt }`. Both accept pending sessions.

### `POST /auth/change-password`
Body `{ currentPassword, newPassword }`. Enforces the password policy, clears `mustChangePassword`, revokes the user's other sessions.

## Second factor (TOTP, ADR-0028)

Time-based one-time password (RFC 6238: HMAC-SHA1, 6 digits, 30 s, drift of one step on each side, a step is never accepted twice), enrolled from "My account > Security" with any authenticator application. Secret sealed with AES-256-GCM under a key derived from `SECRET_KEY` (`secrets.ts`); recovery codes stored as keyed hashes; trusted-device tokens stored as SHA-256. The session gate is method independent (`sessions.mfa_verified_at`), so another factor or an identity provider (Entra ID / OIDC, which then carries its own MFA) can be added without changing the session model.

| Method and path | Session accepted | Body / result |
|---|---|---|
| `GET /auth/mfa` | full, or blocked by the obligation | `{ enabled, method, confirmedAt, pendingEnrolment, recoveryCodesRemaining, trustedDevices: [{ id, createdAt, lastUsedAt, expiresAt, userAgent, current }], required, obligation, issuer }` |
| `POST /auth/mfa/enrol` | full, or blocked | Starts (or restarts) an enrolment: `{ secret, otpauthUrl, issuer, account }`, returned **once**; nothing is active yet. `409` when a factor is already active |
| `POST /auth/mfa/enrol/confirm` | full, or blocked | `{ code }` → `{ recoveryCodes: string[10] }` (shown once). Activates the factor, revokes the user's **other** sessions, marks this one verified. Audit `auth.mfa_enrolled` |
| `POST /auth/mfa/verify` | pending | `{ code }` or `{ recoveryCode }`, `rememberDevice?` → `{ ok, expiresAt, usedRecoveryCode, recoveryCodesRemaining, mustChangePassword }`. Turns the pending session into a full one (policy idle and absolute limits from now); with `rememberDevice` sets the `mdp_device` cookie (`MFA_TRUSTED_DEVICE_DAYS`, path `/api/core/auth`, HttpOnly). Audit `auth.mfa_verified`, `auth.mfa_recovery_used`, `auth.mfa_failed` |
| `POST /auth/mfa/disable` | full | `{ password, code }`. Removes factor, recovery codes and trusted devices. `409` when the role requires the factor. Audit `auth.mfa_disabled` |
| `POST /auth/mfa/recovery-codes` | full | `{ code }` → `{ recoveryCodes }`: new set, the previous one stops working. Audit `auth.mfa_recovery_codes_regenerated` |
| `DELETE /auth/mfa/devices` and `DELETE /auth/mfa/devices/:id` | full | Forgets every trusted device, or one. Audit `auth.trusted_device_revoked` |
| `POST /users/:id/mfa-reset` | administrator (`user:manage`) | `{ hadFactor }`. Removes the user's factor, recovery codes and trusted devices, revokes **all** their sessions, restarts the grace period, queues an e-mail (`mfa_reset`, system message, cannot be silenced). Audit `user.mfa_reset` |

Attempts on `verify`, `confirm`, `disable` and `recovery-codes` are rate limited per account and per IP like the password (`LOGIN_RATE_LIMIT_*`). No secret, code or token ever reaches the audit log or the application logs.

**Obligation by role.** `MFA_REQUIRED_ROLES` (default empty: nobody is obliged, decision of 7 Nov. 2026; the production list before real data is `administrator,project_manager,country_analyst,hq_reviewer,regional_reviewer`; names unknown to the running version are ignored) lists the roles that must enrol. A user holding one of them without a factor gets a grace period of `MFA_GRACE_DAYS` (default 7) counted from the **first sign-in** that noticed the obligation (`users.mfa_grace_started_at`); the interface shows a banner, then redirects to `/account/security?required=1`. After the period every route except the enrolment ones answers `403 mfa_enrolment_required`. Enrolment, or an administrator reset (which restarts the period), lifts it. `MFA_ISSUER` (default `MDP`) is the label shown by the authenticator application.

### `GET|PUT /settings/auth` (administrator)
Password, lockout and session policy of the administrator's country (R-AC-4, R-AC-5). `PUT` takes any subset, returns the full policy, and is audited with previous and new values.

| Field | Default | Meaning |
|---|---|---|
| `passwordMinLength` | 12 | 8 to 128 |
| `passwordRequireUpper/Lower/Digit/Symbol` | true | character classes |
| `passwordMaxAgeDays` | 0 | 0 = no expiry; otherwise the next login forces a change |
| `lockoutThreshold` / `lockoutMinutes` | 5 / 15 | consecutive failures / lock duration |
| `sessionIdleMinutes` / `sessionAbsoluteHours` | 30 / 12 | sliding idle timeout / hard limit |
| `mfaRequired` | false | reserved (the obligation is driven by `MFA_REQUIRED_ROLES` for now) |

External identity providers (Entra ID, OIDC, SAML) plug in by creating the same `sessions` row after their own callback; `users.auth_provider` and `users.external_id` are already in the schema (R-AC-4, open question Q13). `LoginResult.method` and the `AuthenticationMethod` / `SecondFactorMethod` vocabulary of `@mdp/shared` (`mfa.ts`) are the extension points: a provider that performs its own MFA creates the session with `mfa_verified_at` set.

## Users (administrator only, `user:manage`)

User object: `{ id, countryId, email, name, locale ("fr"|"en"), status ("active"|"disabled"), authProvider, mustChangePassword, mfaEnabled, mfaGraceStartedAt, lastLoginAt, lockedUntil, failedLoginCount, createdAt, updatedAt }`. The password hash and the TOTP secret are never returned.

| Method and path | Body / query | Result |
|---|---|---|
| `GET /users` | `q` (name or e-mail), `status`, `projectId`, `limit` (1-200, default 50), `offset` | `{ items: (User & { memberships[] })[], total }` |
| `POST /users` | `{ email, name, countryId?, locale?, password?, mustChangePassword? }` | `201 { user, generatedPassword? }`. Without `password` the server generates one that meets the policy and returns it **once** |
| `GET /users/:id` | none | User with `memberships[]` (a user may read their own record) |
| `PATCH /users/:id` | any of `name`, `email`, `locale`, `countryId`, `status` | Updated user. `status: "disabled"` deactivates the account and revokes its sessions; there is no `DELETE`. Cannot disable yourself or the last active administrator |
| `POST /users/:id/password-reset` | `{ password?, mustChangePassword? }` (body optional) | `{ generatedPassword? }`. Sets a new password, forces change at next login (default), clears lockout, revokes sessions |
| `POST /users/:id/mfa-reset` | none | `{ hadFactor }`. See "Second factor": removes the factor, revokes sessions, notifies the user |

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

Actions recorded by this module: `user.create`, `user.update`, `user.disable`, `user.enable`, `user.password_reset`, `user.mfa_reset`, `membership.grant`, `membership.revoke`, `project.create`, `settings.auth_policy.update`, `auth.login` (`newValue.method`, `mfaPending`, `trustedDevice`, `mfaObligation`), `auth.login_failed`, `auth.account_locked`, `auth.logout`, `auth.password_change`, `auth.mfa_enrolment_started`, `auth.mfa_enrolled`, `auth.mfa_verified`, `auth.mfa_failed` (`phase`: enrolment, login, disable, recovery_codes), `auth.mfa_recovery_used`, `auth.mfa_recovery_codes_regenerated`, `auth.mfa_disabled`, `auth.trusted_device_revoked`, `audit.export`.

## CSP violation reports

`POST /api/core/csp-report` (ADR-0026): receiver for browser `report-uri` / `report-to` reports. No session, no CSRF check, no body echoed. Accepts `application/csp-report` (`{ "csp-report": {...} }`) and `application/reports+json` (array of `{ type: "csp-violation", body }`); body read as a stream and capped at 16 KiB (`413`), at most 20 reports per request, `429 rate_limited` with `Retry-After` beyond `CSP_REPORT_RATE_LIMIT_MAX` per client address and minute. Always `204` otherwise, even for unparseable input. Logged per report (`msg: "csp_violation"`): directive, blocked origin + path, document path, source file, line, disposition; never the policy text, a script sample or a query string.

## Health

`GET /api/health` (no authentication, no sensitive data): `200 { status: "ok", checks: { database: "up" }, time }`, or `503` with `status: "degraded"` when the database does not answer within 2 s.

## Database

Migrations: `packages/db/migrations/NNNN_name.{up,down}.sql`, applied by `pnpm db:migrate`, reverted by `pnpm db:rollback [steps]`. Core identity: `0001_core_identity` (countries, projects, users, memberships, sessions, settings, rate_limits, audit_events) and `0084_mfa_totp` (`user_mfa`, `mfa_recovery_codes`, `trusted_devices`, `users.mfa_grace_started_at`). The country dimension is on `projects`, `users`, `settings` and `audit_events`; Madagascar (`MG`) is inserted by the migration.

Not yet in the schema (later tickets of BE-02): forms, submissions (partitioned), datasets, locations, indicators, comments, export jobs.
