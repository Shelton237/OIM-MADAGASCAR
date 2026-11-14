# MDP — Plan de correction sécurité (lots prêts à confier)

- **Auteur :** agent `security-engineer`. **Date :** 14 novembre 2026. **Sources :** [`audit-applicatif.md`](audit-applicatif.md) (SEC-01 à SEC-23), [`modele-menaces.md`](modele-menaces.md) (exigences G1–G8), `../dhis2/audit-connecteur.md` (AUD-xx), `../infra/inventaire-outils.md` (C/M/m).
- **Règles de découpage :** un lot = une PR = un propriétaire (agents du §7 de `CLAUDE.md`, ou `devops-sre` pour `deploy/` et `.github/` avec revue de Saturin). **Aucun fichier n'apparaît dans deux lots** (matrice §4). Quand deux lots du même propriétaire touchent le même domaine, ils sont séquencés.
- **Fichiers transverses** (`CHANGELOG.md`, `CLAUDE.md`, `docs/architecture.md`) : chaque PR fournit son texte d'entrée CHANGELOG dans sa description ; l'orchestrateur principal l'intègre séquentiellement (TEAM.md, règle 7).
- **Rien n'est fusionné ni déployé sans revue de Saturin et accord de la DG** ; aucun identifiant DHIS2 national ne doit être saisi avant les lots P0 et les exigences G1–G8.
- **Coordination avec les lots du connecteur DHIS2** (AUD-xx, `dhis2-specialist`) : S7 et S8 modifient `packages/shared/src/integrations.ts` et `apps/worker/integrations/src/export/service.ts`, que les corrections AUD-01 à AUD-17 modifient aussi. Ces PR doivent être **séquencées** (même propriétaire, une à la fois), jamais menées en parallèle. Les numéros de migration se prennent dans l'ordre de création (ADR-0016) : le premier libre au moment de la PR (0088 si aucune autre n'a été créée entre-temps).

## 1. Vue d'ensemble

| Lot | Priorité | Propriétaire | Objet | Constats | Dépend de |
|---|---|---|---|---|---|
| S1 | P0 | workflow-reports | Garde SSRF dans la passerelle de notifications (worker) | SEC-01 | — |
| S2 | P0 | data-core | Garde sortante (épinglage DNS, URL des canaux), corps bornés, CSRF strict, journal d'erreur | SEC-01, SEC-05, SEC-07, SEC-17, SEC-21 | — |
| S3 | P0 | data-core | Authentification : renouvellement de session, ré-authentification, garde-fous de production, politique MFA | SEC-02, SEC-08, SEC-13, SEC-18, SEC-22 | — |
| S4 | P0 | data-core | Trousseau de clés versionné et rotation de `SECRET_KEY` | SEC-04 | — |
| S5 | P0 | workflow-reports | Adoption du trousseau (secrets d'export, IA, liens de rapports) | SEC-04 | S4 |
| S6 | P0 | ingestion | Adoption du trousseau (jeton KoBo) | SEC-04 | S4 |
| S7 | P0 | data-core | Schéma de gouvernance de l'envoi réel ; échéance des jetons partenaires | SEC-03, SEC-09 | AUD lots data-core sur `integrations.ts` (séquence) |
| S8 | P0 | workflow-reports | Approbation à deux, ré-authentification, quotas, vues et audit des exports | SEC-03, SEC-05 (route `validate`), SEC-10, SEC-14, SEC-19, SEC-20 | S3, S7 ; AUD lots sur `service.ts` (séquence) |
| S9 | P1 | frontend | Échappement des infobulles, case MFA trompeuse, `next` | SEC-06, SEC-08, SEC-23 | — |
| S10 | P0 | frontend | Console d'approbation de l'envoi réel | SEC-03 | S8, S9 |
| S11 | P1 | ingestion | Garde sur la réduction des champs personnels exclus | SEC-12 | Décision DG / privacy-officer, S6 (séquence) |
| S12 | P1 | data-core | Purge des données techniques (sessions, IP, limites) | SEC-11 | Durées validées par privacy-officer / DG ; S2, S3, S4, S7 fusionnés (séquence data-core) |
| S13 | P2 | analytics | Filtre de pays des sites, SQL paramétré | SEC-15, SEC-16 | — |
| S14 | P0 | devops-sre (revue Saturin) | CI : secret scanning, Trivy étendu, ZAP, épinglage | M7, m2, m3 | — |
| S15 | P1 | devops-sre (revue Saturin) | Apache et exemple d'environnement serveur | SEC-05, SEC-09, G1 | S4 (nom de variable) |

Ordre conseillé : S1 ∥ S2 ∥ S4 ∥ S9 ∥ S13 ∥ S14 → S3 (après S2, même propriétaire) → S5 ∥ S6 → S7 → S8 → S10 ; S11, S12, S15 dès leurs décisions. Les lots d'un même propriétaire sont faits l'un après l'autre (data-core : S2 → S3 → S4 → S7 → S12, ou S4 avant S3 si la rotation presse).

## 2. Fiches de lots

### S1 — Passerelle de notifications sous garde SSRF (workflow-reports, P0)
- **Fichiers :** `apps/worker/core/gateway/adapters.ts`, `apps/worker/core/gateway/http.ts`, `apps/worker/core/index.ts`, `apps/worker/core/gateway/gateway.test.ts`, nouveau `apps/worker/core/gateway/outbound.test.ts`.
- **Travail :** construire les adaptateurs avec `createGuardedFetch({ label: "Notification channel URL" })` de `@mdp/db` (aucune modification de `packages/db`) ; adapter `FetchLike` ; une `OutboundRefusedError` devient une `DeliveryError` permanente avec motif `outbound_refused` ; interdire les en-têtes `host`, `cookie`, `x-forwarded-*` dans `HttpJsonSmsAdapter`.
- **Critères d'acceptation / tests :** URL littérale privée, nom résolu en adresse privée (lookup injecté), réponse 307 → échec sans second appel ; espion prouvant que `buildChannelAdapters()` n'utilise pas `globalThis.fetch` ; tests existants verts.
- **Docs :** description de PR + texte CHANGELOG (« Sécurité »).

### S2 — Garde sortante et limites HTTP (data-core, P0)
- **Fichiers :** `packages/db/src/outbound.ts`, `packages/db/src/http.ts`, `packages/db/src/notification-channels.ts`, `apps/web/app/api/(core)/core/notifications/webhooks/twilio/[id]/route.ts`, `apps/web/app/api/(core)/core/notifications/webhooks/whatsapp/[id]/route.ts`, `docs/api/core-settings.md`, nouveaux `packages/db/test/outbound-pinning.test.ts`, `packages/db/test/http-limits.test.ts`, `packages/db/test/notification-channel-urls.test.ts`.
- **Travail :**
  1. Épingler l'adresse validée pour la connexion (agent undici avec `connect.lookup` retournant l'adresse contrôlée ; nom conservé pour SNI et TLS). Si l'ajout de la dépendance `undici` (MIT) est retenu, le signaler dans la PR (licence vérifiée par la CI).
  2. `assertOutboundUrl` sur `settings.url`, `settings.baseUrl`, `secrets.url` dans `createChannel`/`updateChannel`.
  3. `parseBody`/`parseOptionalBody` : plafond par défaut 1 Mio via `readBodyLimited`, paramètre optionnel pour les imports bornés explicitement ; webhooks Twilio/WhatsApp lus avec `readBodyLimited`.
  4. `assertSameOrigin` : en production, cookie de session présent et ni `Origin` ni `Sec-Fetch-Site` → 403.
  5. Journal 500 : `err.name`, code SQLSTATE, message tronqué sans valeurs entre guillemets.
- **Tests :** rebinding simulé (lookup qui change de réponse) ; 422 `outbound_refused` à l'enregistrement d'un canal vers `https://169.254.169.254/` ; flux `chunked` de 5 Mio → refus sans dépasser le plafond lu ; POST mutant sans en-tête de provenance → 403 ; message d'erreur journalisé sans valeur.

### S3 — Authentification et garde-fous de production (data-core, P0)
- **Fichiers :** `packages/db/src/mfa.ts`, `packages/shared/src/env.ts`, `packages/shared/src/password.ts`, `apps/web/app/api/(core)/core/auth/mfa/verify/route.ts`, `apps/web/app/api/(core)/core/auth/mfa/enrol/confirm/route.ts`, `docs/api/users.md`, `docs/runbooks/comptes-et-acces.md`, nouveaux `packages/db/test/mfa-session-rotation.test.ts`, `packages/db/test/reauth.test.ts`, `packages/shared/src/env-production.test.ts`.
- **Travail :**
  1. Nouveau jeton de session à la vérification du second facteur et à la confirmation d'enrôlement ; ancien révoqué ; cookie renvoyé par les deux routes (SEC-13).
  2. Aide `assertRecentReauth(db, session, proof)` : code TOTP valide (ou mot de passe si aucun facteur) vérifié dans la requête, avec limite de débit ; utilisée par S8 (SEC-03).
  3. `getServerEnv` en `NODE_ENV=production` hors `DEMO_MODE` : refus d'`APP_BASE_URL` non HTTPS et d'`ALLOW_INSECURE_OUTBOUND=true` (variable ajoutée au schéma) ; avertissement exposé pour `CSP_REPORT_ONLY=true` et `MFA_REQUIRED_ROLES` vide (SEC-18, SEC-02).
  4. `authPolicySchema.mfaRequired` marqué obsolète et ignoré (accepté pour compatibilité, documenté) ; commentaire corrigé (SEC-08).
  5. Runbook : verrouillage déclenchable par un tiers, déverrouillage, alerte (SEC-22).
- **Tests :** ancien jeton refusé après vérification ; `assertRecentReauth` refuse un code rejoué ou absent ; combinaisons d'environnement refusées avec le nom de la variable.

### S4 — Trousseau de clés versionné (data-core, P0)
- **Fichiers :** `packages/db/src/secrets.ts`, nouveau `packages/db/scripts/rekey-secrets.ts`, nouveau `packages/db/test/secrets-keyring.test.ts`, nouveau `docs/runbooks/rotation-des-secrets.md`, `.env.example`.
- **Travail :** format `v2:<kid>:iv:tag:ct` (le `kid` est une empreinte courte de la clé, jamais la clé) ; `SECRET_KEY` courante + `SECRET_KEY_PREVIOUS` facultative, lue directement dans l'environnement comme aujourd'hui (`secrets.ts:11`, pour ne pas toucher `env.ts` modifié par S3) ; lecture des formats `v1` existants des trois modules ; HMAC des codes de secours vérifié sous les deux clés ; fonctions exportées `sealSecret`, `openSecret`, `keyedHashCandidates`, `currentKeyId`. Script de rechiffrement idempotent, transactionnel par table, audité (`secrets.rekey`), mode « essai à blanc » par défaut. Runbook : ordre (déployer avec les deux clés → rechiffrer → retirer l'ancienne), retour arrière, effet sur les liens de rapports (révoqués), contrôle final.
- **Tests :** chiffré sous K1, lu avec K2 + K1 précédente ; TOTP et codes de secours valides après rotation ; script relancé deux fois sans effet ; format `v1` lisible.
- **Exploitation :** variable nouvelle `SECRET_KEY_PREVIOUS` (vide) à déclarer dans la PR et la rubrique « Exploitation » ; `deploy/.env.example` traité par S15.

### S5 — Adoption du trousseau, domaine integrations (workflow-reports, P0, après S4)
- **Fichiers :** `apps/worker/integrations/src/crypto.ts`, `apps/worker/integrations/src/reports/links.ts`, nouveau `apps/worker/integrations/test/crypto-keyring.test.ts`.
- **Travail :** `encryptSecret`/`decryptSecret` délèguent au trousseau en gardant la lecture du format `v1` actuel (séparateur `:`) ; signature des liens sous la clé courante, vérification sous courante et précédente. Contexte HKDF propre conservé.
- **Tests :** secret d'export `v1` hérité lisible ; lien signé sous K1 valide pendant la période de recouvrement ; secret jamais présent dans une erreur.

### S6 — Adoption du trousseau, domaine ingestion (ingestion, P0, après S4)
- **Fichiers :** `apps/worker/ingestion/src/crypto.ts`, nouveau `apps/worker/ingestion/test/crypto-keyring.test.ts`.
- **Travail :** idem S5 pour le jeton KoBo (format hérité à séparateur `.`) ; `matchesSecretHash` inchangé.
- **Tests :** jeton `v1.` hérité lisible ; nouveau format écrit ; rotation K1 → K2 sans perte.

### S7 — Schéma de gouvernance des exports et des jetons (data-core, P0)
- **Fichiers :** nouvelle migration `packages/db/migrations/<NNNN>_export_live_approval.{up,down}.sql` (additive : `export_targets.live_decision_ref text NULL`, `live_requested_by uuid NULL`, `live_requested_at timestamptz NULL`, `live_approved_by uuid NULL`, `live_approved_at timestamptz NULL`), `packages/db/src/schema-integrations.ts`, `packages/shared/src/integrations.ts`, `packages/db/src/users.ts`, nouveau `packages/db/test/export-governance-schema.test.ts`.
- **Travail :** schémas zod : `liveEnabled` retiré de la création (ou refusé à `true`), champs `decisionRef` (texte, 1–200), actions « demander » / « approuver » ; `createFeedTokenSchema.expiresAt` obligatoire, au plus 365 jours après la création ; à la désactivation d'un utilisateur, révocation auditée des jetons partenaires qu'il a créés (règle à confirmer par la DG, sinon simple signalement).
- **Tests :** migration up/down sur base de test ; jeton sans échéance → 422 ; désactivation → jetons révoqués et audit `feed.token.revoke` avec motif.
- **Coordination :** séquencer avec les corrections AUD-05/AUD-06 (même fichier `integrations.ts`).

### S8 — Gouvernance et quotas des exports (workflow-reports, P0, après S3 et S7)
- **Fichiers :** `apps/worker/integrations/src/export/service.ts`, `apps/web/app/api/(integrations)/integrations/export-targets/route.ts`, `apps/web/app/api/(integrations)/integrations/export-targets/[id]/route.ts`, nouveau `apps/web/app/api/(integrations)/integrations/export-targets/[id]/live/route.ts` (demande, approbation, retrait), `apps/web/app/api/(integrations)/integrations/export-jobs/[id]/payload/route.ts`, `apps/web/app/api/(integrations)/integrations/report-files/[runId]/[format]/route.ts`, `apps/web/app/api/(integrations)/integrations/report-templates/validate/route.ts`, `docs/api/integrations.md`, nouveau `apps/worker/integrations/test/export-security.test.ts`.
- **Travail :**
  1. Envoi réel : demande par A, approbation par B ≠ A, `decisionRef` obligatoire, `assertRecentReauth` (S3) pour demander, approuver, changer URL/secret, activer `retractRemoved` ; changement d'origine ou de secret → `liveEnabled=false` et approbation effacée ; audit `export_target.live_requested|approved|revoked`.
  2. Quotas : tâches réelles par utilisateur et par cible (`hitRateLimit`, valeur configurable, défaut 10/h) ; une seule tâche réelle active par cible.
  3. Vue réduite des cibles pour les non-administrateurs (sans `config` ni `secretHint`).
  4. Audit `export.payload.view` de la consultation JSON.
  5. `report-files` : `clientIp(req)` pour l'audit.
  6. `report-templates/validate` : permission vérifiée avant lecture, corps lu par `readBodyLimited`.
- **Tests :** scénarios (a)–(e) de SEC-03 ; 11e tâche réelle → 429 ; analyste sans `config` ; un événement d'audit par consultation ; IP d'audit = celle du proxy de confiance ; `validate` sans session → 401 sans lecture du corps.
- **Coordination :** séquencer avec les corrections AUD-01, AUD-03, AUD-04, AUD-10, AUD-17 (même `service.ts`).

### S9 — Rendu et console, corrections indépendantes (frontend, P1)
- **Fichiers :** `apps/web/features/dashboards/charts/options.ts`, nouveau `apps/web/features/dashboards/charts/options-escape.test.ts`, `apps/web/features/admin/settings/SettingsPage.tsx`, `apps/web/features/shell/lib/preferences.ts`, nouveau `apps/web/features/shell/lib/preferences-next.test.ts`.
- **Travail :** échapper `p.name` dans tout formateur renvoyant une chaîne ; retirer la case « MFA requise » (la clé de traduction devenue inutile est retirée par S10, qui possède `admin.*.json`) ; `safeNextPath` refuse les caractères de contrôle.
- **Tests :** formateur avec `<b>` → `&lt;b&gt;` ; `safeNextPath("/\t/x.org") === "/"` ; écran Paramètres sans la case.

### S10 — Console d'approbation de l'envoi réel (frontend, P0, après S8 et S9)
- **Fichiers :** `apps/web/features/admin/export/**`, `apps/web/messages/parts/admin.fr.json`, `apps/web/messages/parts/admin.en.json`.
- **Travail :** écran de demande et d'approbation (référence de décision, saisie du code de ré-authentification, demandeur ≠ approbateur visibles), bandeau d'état « envoi réel actif, approuvé par … le … », suppression de la clé de traduction de la case MFA. Spécification UX par `ux-product-designer` avant codage.
- **Tests :** tests de composants (le bouton « Approuver » est absent pour le demandeur) ; parité FR/EN (`i18n.test.ts`).

### S11 — Garde sur les champs personnels exclus (ingestion, P1, après décision)
- **Fichiers :** `apps/worker/ingestion/src/admin.ts`, `apps/web/app/api/(ingestion)/ingestion/forms/[id]/route.ts`, `docs/api/ingestion.md`, nouveau `apps/worker/ingestion/test/pii-exclusion-guard.test.ts`.
- **Travail :** toute réduction de `excludeFields` exige le rôle décidé par la DG (proposition : `connector:manage`) et un motif ; événement d'audit distinct `form.pii_exclusion_reduced` ; notification aux administrateurs.
- **Tests :** chef de projet qui retire un champ → 403 ; ajout → 200 ; administrateur avec motif → 200 + événement distinct.

### S12 — Purge des données techniques (data-core, P1, après validation des durées)
- **Fichiers :** `packages/db/src/retention.ts`, nouveau `packages/db/test/retention-technical.test.ts`, `docs/runbooks/suppression-et-droit-acces.md`.
- **Travail :** sessions expirées ou révoquées depuis plus de N jours, appareils de confiance expirés, fenêtres de limitation anciennes, `feed_access_log.ip` mis à `NULL` après N jours ; compteurs ajoutés au résultat de la purge. Durées proposées (30 j, 30 j, 1 j, 90 j) à valider par privacy-officer / DG (EXT-10).
- **Tests :** jeu synthétique daté, purge, vérification des lignes et compteurs ; aucune ligne récente touchée.

### S13 — Requêtes analytics (analytics, P2)
- **Fichiers :** `apps/worker/analytics/src/geo.ts`, `apps/worker/analytics/src/contract.ts`, nouveau `apps/worker/analytics/test/security-scope.test.ts`.
- **Travail :** `sitesById` filtré par pays (paramètre obligatoire) ; remplacement des `sql.raw` de `contract.ts:827` et `:1032` par `textArray()`.
- **Tests :** site d'un autre pays → 404 ; `form_key` avec `'` et `\` → résultat correct.

### S14 — Sécurité de la CI (devops-sre, revue Saturin, P0)
- **Fichiers :** `.github/workflows/ci.yml`, nouveau `.gitleaks.toml`, nouveau `security/zap-baseline.tsv`.
- **Travail :** reprend M7, m2, m3 de l'inventaire (un seul lot, pas de doublon) avec les seuils du §3 ; garder `node --test .github/scripts/deploy.test.mjs` vert.
- **Tests :** job gitleaks en échec sur un faux secret ajouté dans une branche de test ; ZAP en échec sur une alerte de niveau élevé simulée ; preuve d'exécution dans la PR.

### S15 — Apache et environnement serveur d'exemple (devops-sre, revue Saturin, P1)
- **Fichiers :** `deploy/apache/oim-madagascar.conf`, `deploy/apache/security-headers.conf`, `deploy/.env.example`.
- **Travail :** `LimitRequestBody` global (proposition 12 Mio) et `RequestReadTimeout` ; `LogFormat` sans chaîne de requête (ou `key=` masqué) pour `/api/integrations/feed/` ; `SECRET_KEY_PREVIOUS=` documenté ; valeur recommandée `MFA_REQUIRED_ROLES=administrator,project_manager` en commentaire (la valeur réelle relève de la DG et de Saturin).
- **Tests :** `apache2ctl configtest` dans le laboratoire (MDH-03) ; `node --test .github/scripts/deploy.test.mjs`.

## 3. Seuils de la CI et des analyses de sécurité (proposition)

| Contrôle | Seuil bloquant | Exceptions |
|---|---|---|
| `pnpm audit --prod` | `high` et `critical` (existant) | `security/audit-exceptions.json`, datées, 30 jours max, motif |
| Trivy images MDP (`vuln`) | CRITICAL corrigible (existant) ; HIGH corrigible bloquant **30 jours** après publication du correctif | `security/trivyignore` avec date d'expiration |
| Trivy `misconfig` (Dockerfile, compose) | HIGH et CRITICAL | idem |
| Trivy images tierces (`postgis`, `pgbouncer`, `gotenberg`) | rapport seulement (non bloquant) puis CRITICAL bloquant à J+60 | — |
| gitleaks (historique de la PR) | toute détection | `.gitleaks.toml` limité aux chemins de tests synthétiques (`apps/worker/integrations/test/`) |
| SBOM CycloneDX | produit et publié en artefact pour chaque image | — |
| OWASP ZAP « baseline » sur l'application du job `e2e` | toute alerte de niveau élevé ; moyen = avertissement | `security/zap-baseline.tsv` |
| Tests de sécurité de non-régression | 100 % verts (tests listés dans les lots S1–S13) | aucune |
| Licences | GPL/AGPL/SSPL refusées (existant) | — |
| Actions GitHub | épinglées par SHA ; image Trivy par digest | — |

## 4. Matrice de non-chevauchement des fichiers

Chaque ligne liste les fichiers modifiés ou créés ; aucun chemin n'apparaît deux fois.

| Lot | Fichiers |
|---|---|
| S1 | `apps/worker/core/gateway/{adapters,http,gateway.test,outbound.test}.ts`, `apps/worker/core/index.ts` |
| S2 | `packages/db/src/{outbound,http,notification-channels}.ts`, `apps/web/app/api/(core)/core/notifications/webhooks/{twilio,whatsapp}/[id]/route.ts`, `docs/api/core-settings.md`, `packages/db/test/{outbound-pinning,http-limits,notification-channel-urls}.test.ts` |
| S3 | `packages/db/src/mfa.ts`, `packages/shared/src/{env,password}.ts`, `apps/web/app/api/(core)/core/auth/mfa/{verify,enrol/confirm}/route.ts`, `docs/api/users.md`, `docs/runbooks/comptes-et-acces.md`, `packages/db/test/{mfa-session-rotation,reauth}.test.ts`, `packages/shared/src/env-production.test.ts` |
| S4 | `packages/db/src/secrets.ts`, `packages/db/scripts/rekey-secrets.ts`, `packages/db/test/secrets-keyring.test.ts`, `docs/runbooks/rotation-des-secrets.md`, `.env.example` |
| S5 | `apps/worker/integrations/src/crypto.ts`, `apps/worker/integrations/src/reports/links.ts`, `apps/worker/integrations/test/crypto-keyring.test.ts` |
| S6 | `apps/worker/ingestion/src/crypto.ts`, `apps/worker/ingestion/test/crypto-keyring.test.ts` |
| S7 | `packages/db/migrations/<NNNN>_export_live_approval.{up,down}.sql`, `packages/db/src/schema-integrations.ts`, `packages/shared/src/integrations.ts`, `packages/db/src/users.ts`, `packages/db/test/export-governance-schema.test.ts` |
| S8 | `apps/worker/integrations/src/export/service.ts`, `apps/web/app/api/(integrations)/integrations/{export-targets/route,export-targets/[id]/route,export-targets/[id]/live/route,export-jobs/[id]/payload/route,report-files/[runId]/[format]/route,report-templates/validate/route}.ts`, `docs/api/integrations.md`, `apps/worker/integrations/test/export-security.test.ts` |
| S9 | `apps/web/features/dashboards/charts/{options,options-escape.test}.ts`, `apps/web/features/admin/settings/SettingsPage.tsx`, `apps/web/features/shell/lib/{preferences,preferences-next.test}.ts` |
| S10 | `apps/web/features/admin/export/**`, `apps/web/messages/parts/admin.{fr,en}.json` |
| S11 | `apps/worker/ingestion/src/admin.ts`, `apps/web/app/api/(ingestion)/ingestion/forms/[id]/route.ts`, `docs/api/ingestion.md`, `apps/worker/ingestion/test/pii-exclusion-guard.test.ts` |
| S12 | `packages/db/src/retention.ts`, `packages/db/test/retention-technical.test.ts`, `docs/runbooks/suppression-et-droit-acces.md` |
| S13 | `apps/worker/analytics/src/{geo,contract}.ts`, `apps/worker/analytics/test/security-scope.test.ts` |
| S14 | `.github/workflows/ci.yml`, `.gitleaks.toml`, `security/zap-baseline.tsv` |
| S15 | `deploy/apache/{oim-madagascar,security-headers}.conf`, `deploy/.env.example` |

Fichiers partagés **avec les lots AUD-xx** (hors de cette matrice, à séquencer) : `packages/shared/src/integrations.ts` (S7), `apps/worker/integrations/src/export/service.ts` (S8), `docs/api/integrations.md` (S8).

## 5. Rotation et révocation des identifiants (proposition de politique)

| Identifiant | Rotation | Révocation immédiate si | Qui |
|---|---|---|---|
| `SECRET_KEY` | annuelle et à tout départ d'un détenteur ou soupçon de fuite, selon `rotation-des-secrets.md` (S4) | fuite de `deploy/.env` ou d'une sauvegarde | Saturin, sur accord DG |
| PAT / compte de service DHIS2 | échéance ≤ 90 jours fixée dans DHIS2, rappel 14 jours avant | fuite, départ, changement d'instance | Ministère (émission), administrateur MDP (saisie), approbation à deux (S8) |
| Jeton API KoBo | annuelle | fuite, départ du titulaire du compte KoBo | Administrateur OIM / MDP |
| Secret du webhook KoBo | annuelle (`POST /api/ingestion/connector/webhook-secret`), puis mise à jour du service REST KoBo ; le rattrapage couvre l'intervalle | fuite | Administrateur |
| Jetons partenaires | échéance ≤ 365 jours (S7) | départ du partenaire ou du créateur, usage anormal (journal d'accès) | Chef de projet |
| Clé IA, secrets des canaux de notification | annuelle | fuite, changement de fournisseur | Administrateur |
| Clés UptimeRobot / healthchecks.io | immédiate (déjà passées en clair, inventaire M3) | — | Saturin |
| Clé SSH de déploiement | annuelle, clé dédiée | départ d'un détenteur | Saturin, DG (GitHub) |
| Sessions utilisateurs | expiration d'inactivité 30 min et absolue 12 h (politique actuelle) | désactivation, changement de mot de passe, réinitialisation MFA (existant) | Automatique |

## 6. Actions hors PR (décisions et réglages)

| Action | Responsable | Préalable à |
|---|---|---|
| Décider la liste `MFA_REQUIRED_ROLES` (proposition : `administrator,project_manager`), puis réglage et constat | DG, puis Saturin | Saisie de tout identifiant DHIS2 (G1) |
| Choisir le relais SMTP (réinitialisations MFA, alertes) | DG, Saturin (M2) | G1 |
| Décider qui peut demander et approuver l'envoi réel (EXT-09) et la politique de suppression (EXT-08) | DG avec OIM / ministère | S8, S10 |
| Décider le rôle habilité à réduire les champs personnels exclus | DG, privacy-officer | S11 |
| Valider les durées de conservation des données techniques | privacy-officer, DG (EXT-10) | S12 |
| Constater sur le serveur : `CSP_REPORT_ONLY=false`, `ALLOW_INSECURE_OUTBOUND=false`, `OUTBOUND_ALLOWED_PRIVATE_HOSTS` vide, `TRUSTED_PROXY_HOPS=1`, `APP_BASE_URL` en HTTPS, aucune variable `NODE_TLS_REJECT_UNAUTHORIZED` | Saturin (lecture seule) | G3, G5 |
| Protéger `main`, activer secret scanning et 2FA de l'organisation | DG, Saturin (C1) | Toute fusion de ces lots |
| Sauvegardes chiffrées hors serveur | Saturin, DG (C2) | G7 |
| Corriger `inventaire-outils.md` §1.7 : la purge de rétention tourne par défaut (`apps/worker/src/maintenance.ts:29`) | Orchestrateur | — |
