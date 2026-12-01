# Architecture de MDP

Document de référence pour comprendre le système avant d'y toucher. Les raisons des choix sont dans `docs/decisions/` ; les contrats d'API détaillés dans `docs/api/`. À mettre à jour dans la PR qui change ce qu'il décrit.

## 1. Vue d'ensemble

```mermaid
flowchart LR
  subgraph OIM
    KF[KoboToolbox\nformulaires terrain]
  end
  subgraph Serveur["Serveur (Docker Compose)"]
    AP[Apache de l'hôte\nTLS, en-têtes]
    WEB[apps/web\nNext.js : écrans + API]
    WK[apps/worker\nNode : files pg-boss]
    PGB[PgBouncer]
    DB[(PostgreSQL 16\n+ PostGIS)]
  end
  U[Utilisateurs\nmission, siège, admin] -->|HTTPS| AP --> WEB
  KF -->|webhook REST Services| AP
  WK -->|API v2 : rattrapage, réconciliation| KF
  WEB --> PGB --> DB
  WK -->|connexion directe\nLISTEN/NOTIFY| DB
  WK -->|export| DHIS2[(DHIS2)]
  WK -->|courriel| SMTP[(SMTP)]
  WK -.->|Teams, webhook, SMS, WhatsApp si configurés| NOTIF[(Fournisseurs de messages)]
  NOTIF -.->|statuts de livraison signés| AP
  WK -. optionnel .-> IA[(API d'IA)]
```

- **Un seul langage** (TypeScript), un monorepo pnpm + Turborepo (ADR-0001).
- **Une seule base** : PostgreSQL porte les données, les agrégats, la file de tâches (pg-boss) et la géographie (PostGIS). Pas de Redis ni de stockage objet (ADR-0002, ADR-0003).
- Le web est **sans état** (sessions en base) : on peut en lancer plusieurs. Le worker peut aussi tourner en plusieurs exemplaires (pg-boss gère la concurrence).

## 2. Modules du dépôt

| Chemin | Paquet | Rôle | Agent |
|---|---|---|---|
| `apps/web/app/` | `@mdp/web` | Pages (App Router) et routes API groupées par domaine : `api/(core)`, `(ingestion)`, `(analytics)`, `(integrations)`, `health` | frontend / chaque domaine pour ses routes |
| `apps/web/features/shell` | | Socle : en-tête, navigation, contexte projet/round, session, i18n, thème, composants `ui/`, jetons `styles/` | frontend, design-system |
| `apps/web/features/dashboards`, `map` | | Tableau de bord, Points de suivi (`/fmp`), Enquête santé (`/fms`), carte | frontend |
| `apps/web/features/workflow`, `reports` | | Validation (`/validation`), Rapports (`/reports`) | workflow-reports |
| `apps/web/features/admin` | | Console d'administration (`/admin/*` : utilisateurs, audit, KoBo, formulaires, géographie, seuils, export, paramètres) | frontend (+ contrat ingestion) |
| `apps/web/messages` | | Textes FR/EN : base + une partie par domaine | chaque agent pour sa partie |
| `apps/worker/src` | `@mdp/worker` | Point d'entrée : démarre pg-boss, enregistre les domaines, sonde de santé `/health` | data-core |
| `apps/worker/core` | | Notifications, regroupement automatique en lots | workflow-reports |
| `apps/worker/ingestion` | `@mdp/ingestion` | KoBo, normalisation, géographie, quarantaine | ingestion |
| `apps/worker/analytics` | `@mdp/analytics` | Indicateurs, agrégats, seuils, alertes, exports de données | analytics |
| `apps/worker/integrations` | `@mdp/integrations` | Rapports DOCX/XLSX, IA, exports, DHIS2 | workflow-reports |
| `packages/db` | `@mdp/db` | Schéma Drizzle, migrations, sessions, audit, workflow, lots, helpers HTTP (`route`, `requireSession`) | data-core |
| `packages/shared` | `@mdp/shared` | zod, permissions, rôles, états du workflow, schéma d'environnement | data-core |
| `deploy/` | | Dockerfiles, Compose de production, modèle Apache, en-têtes de sécurité | exploitation (Saturin) |

Règles de dépendance : `shared` ne dépend de rien d'interne ; `db` dépend de `shared` ; les domaines du worker dépendent de `db` et `shared` ; `apps/web` importe les domaines du worker pour exécuter les mêmes services dans ses routes (une route = authentifier, valider l'entrée, appeler un service). Un domaine ne lit pas directement les tables d'un autre quand une fonction exposée existe.

## 3. Flux de données

```mermaid
flowchart TD
  A[KoBo : soumission] -->|webhook ou rattrapage| B[ingest : unicité _uuid,\nexclusion des champs personnels]
  B --> C[normalise : date, lieu, site,\neffectif, attributs,\nqualité : délai, complétude,\ndoublon, règles]
  C -->|lieu inconnu| Q[quarantaine\nrésolue par un admin]
  Q -->|alias créé, retraitement| C
  C --> S[(submissions\npartitionnée)]
  S -->|révision KoBo| S2[ancienne ligne superseded_by]
  S -->|réconciliation quotidienne| S3[supprimée dans KoBo : kobo_deleted_at\n_validation_status]
  S2 -->|lot gelé touché| RO[lot repassé en revue\naudit, notification]
  S3 -->|lot gelé touché| RO
  S --> L[regroupement en lots\nrègle par projet]
  L --> W[workflow : provisoire → en revue\n→ validation régionale → validé → publié\nphotographie de la composition]
  RO --> W
  S --> AG[agrégats pré-calculés\njours sales]
  W --> AG
  AG --> E[écrans, carte, alertes]
  W --> R[rapports, exports, DHIS2\nvalidé + publié par défaut]
  AG --> F[flux de données validées\nOData / CSV, jetons partenaires]
  W --> F
  F --> PBI[Power BI, Excel\nministère, OMS, clusters]
```

1. **Arrivée** : webhook (`/api/ingestion/webhook?asset=<uid>`, secret dans l'en-tête `x-mdp-webhook-secret`), champs personnels du formulaire exclus dès la réception quand il est connu et rattaché (ADR-0027), corps rangé dans `ingestion_inbox`, réponse 202 immédiate, traitement en file (la tâche ne porte que l'identifiant de la ligne, ADR-0022) ; ou rattrapage planifié (tick chaque minute, intervalle par connecteur) ; ou réconciliation quotidienne.
2. **Stockage** : charge brute en JSONB, **après** retrait des champs exclus. Une soumission par `_uuid` ; une seule révision vivante par soumission KoBo (ADR-0010).
2b. **Formulaires hors ligne** (ADR-0023) : un XLSForm importé dans la console crée le formulaire et sa version avant toute connexion KoBo (`forms.source = 'xlsform'`, identifiant provisoire `xlsform-<id_string>`), avec une correspondance des champs proposée par une table de préréglages (FMR, FMS) ; à la découverte ou à la synchronisation, l'asset KoBo portant le même `id_string` le rattache en conservant configuration et données.
3. **Normalisation** pilotée par la configuration du formulaire (`forms.normalisation`, éditée dans la console) ; géographie résolue par libellé, alias, point dans un polygone ou site ; sinon quarantaine. Indicateurs de qualité calculés au même moment (ADR-0019) : délai d'envoi, complétude (questions obligatoires), doublon suspecté (signature configurable), règles de contrôle (`range`, `required`, `regex`, `outlier`) qui ajoutent des drapeaux.
4. **Lots** : regroupement automatique par période (semaine par défaut) et par formulaire ou site (ADR-0012), puis workflow de validation à trois niveaux (ADR-0025) : mission (soumission, puis revue par un second membre de l'équipe : règle des quatre yeux), équipe régionale (`regional_review`, dans la plateforme ou dans son propre outil avec fichier de transfert et enregistrement de la décision), siège (publication). Les projets antérieurs restent à deux niveaux (`levels` de la configuration du workflow). À la validation et à la publication, la composition du lot (soumissions utilisables) est photographiée avec son empreinte SHA-256 ; une révision, une suppression ou une restauration KoBo qui la change ensuite renvoie le lot en revue dans la même transaction (ADR-0019).
5. **Agrégats** : recalcul incrémental des jours touchés ; les écrans ne lisent jamais les soumissions brutes (ADR-0005). Chaque réponse porte sa fraîcheur (`asOf`) et sa part provisoire.
6. **Sorties** : rapports et exports sur les états validé et publié par défaut ; l'analyse (rapports, brouillons IA) n'est possible qu'après validation sauf si le projet autorise le provisoire (`reports.requireValidated`, ADR-0025) ; « Données provisoires » si l'utilisateur inclut alors le reste. Chaque version de rapport et chaque export enregistrent les lots utilisés et l'empreinte de leur composition (traçabilité d'un chiffre publié).
7. **Flux de données validées** (ADR-0029) : la plateforme est la source de vérité des données validées ; Power BI (et Excel) n'est qu'une couche de partage alimentée par `GET /api/integrations/feed/{projet}` (OData v4 en lecture seule et CSV, `docs/api/integrations.md`). Le flux lit les mêmes agrégats pré-calculés que les écrans, restreints aux lots validés et publiés, petits effectifs masqués comme pour les rapports, chaque ligne portant les lots et l'empreinte de leur composition ; jamais une soumission. Accès par **jetons partenaires** (un par organisation, portée par collection et niveau, expiration, révocation, limite de débit, journal des accès et audit quotidien agrégé), gérés dans Administration › Flux de données validées. Préparation DHIS2 : essai à blanc téléchargeable (`dataValueSets` JSON) avant toute instance (`docs/runbooks/dhis2.md`).

## 4. Tâches du worker (pg-boss)

| File | Fréquence | Rôle |
|---|---|---|
| `ingestion.catch-up` (tick) | chaque minute | Rattrapage des formulaires dus, avec reprise et back-off |
| partitions d'ingestion | 02:17 chaque jour | Création des partitions mensuelles à venir |
| `ingestion.reconcile` | quotidienne (réglable par connecteur) | Suppressions, statuts de validation, révisions manquantes |
| `analytics.tick` | chaque minute | Recalcul des agrégats des jours sales, seuils, alertes |
| `analytics.reconcile` | 02:00 (fuseau du projet) | Recalcul de contrôle, une transaction par indicateur |
| `analytics.export`, `analytics.drilldown_records` | à la demande | Exports de données |
| `core.notifications.dispatch` | chaque minute | Passerelle de notifications (ADR-0021) : escalade des alertes critiques non prises en charge, puis envoi de l'outbox unique (e-mail, Teams, webhook, SMS, WhatsApp) en deux phases, sans verrou pendant l'appel réseau ; heures calmes, résumés, plafonds, repli |
| `notifications.email` | à la demande | Alertes d'échec KoBo écrites par l'ingestion, déposées dans l'outbox par le worker core |
| `core.datasets.batch` | toutes les 15 min (`DATASET_BATCHING_CRON`) | Regroupement automatique en lots |
| `ingestion.quarantine-watch` | chaque heure, minute 12 (`QUARANTINE_WATCH_CRON`) | Lieux non résolus en attente : notification, rappel à 24 h, remontée à 48 h (`QUARANTINE_REMINDER_HOURS`, `QUARANTINE_ESCALATION_HOURS`) |
| `report_runs` (integrations) | interrogée toutes les 5 s | Génération des rapports Word/Excel |
| `core.retention.purge` | 03:23 UTC (`RETENTION_PURGE_CRON`) | Conservation et minimisation des données personnelles, événement d'audit `retention.purge` (ADR-0022) |
| `core.audit.export` | 00:47 UTC, si `AUDIT_EXPORT_DIR` | Copie NDJSON du journal d'audit, un fichier par jour avec empreinte SHA-256 |

Le worker doit se connecter **directement** à PostgreSQL (pas via PgBouncer en mode transaction) à cause de LISTEN/NOTIFY. Ses connexions de travail portent `statement_timeout = WORKER_STATEMENT_TIMEOUT` (30 min par défaut) ; le défaut du serveur (`PG_STATEMENT_TIMEOUT`, 60 s) vaut pour les requêtes web.

Santé du worker (port interne 3001, non publié) : `GET /health` répond 200 si PostgreSQL répond à `SELECT 1` en moins de 2 s et si pg-boss est démarré, 503 sinon (sonde Docker, donc aussi l'attente `--wait` du déploiement) ; `GET /health/details` (JSON : contrôles, tailles des files pg-boss, âge du dernier rattrapage KoBo) n'est servi qu'en boucle locale ou avec `WORKER_HEALTH_TOKEN`. Supervision : `docs/runbooks/supervision.md`.

## 5. Modèle de données (repères)

- **Pays** dès le départ (`countries`, `country_id` partout) ; Madagascar seul en phase 1.
- **Core** : `users`, `memberships` (rôle par projet ou global), sessions (`mfa_verified_at` : session en attente du second facteur tant que NULL), second facteur (ADR-0028) : `user_mfa` (secret TOTP chiffré, méthode, dernier pas accepté), `mfa_recovery_codes` (empreintes à clé, usage unique), `trusted_devices` (appareils mémorisés, jeton haché, révocables), `users.mfa_grace_started_at` (début du délai de grâce d'un rôle à MFA obligatoire), `audit_events` (écriture seule), `retention_policies` (durées de conservation par projet), `projects` (`settings` JSONB : démo, rounds, mise en page des rapports, tableau de bord par défaut), `datasets` (lots ; `frozen_at`, `composition_sha256`, `changed_after_validation_at`) + `dataset_submissions`, `dataset_snapshots` (compositions figées : identifiants triés et empreinte, fonction `dataset_composition`), `dataset_batching_rules`, commentaires, `workflow_configs` (transitions, états exportables, `levels`, `four_eyes`, `regional_mode`, `reports_require_validated`). Notifications (ADR-0021) : `notification_outbox` (outbox unique de tous les domaines : source, priorité, clé d'idempotence, destinataire utilisateur ou externe, bail, statut fournisseur, coût), `notification_preferences` (événement × canal, résumé), `notification_channels` (fournisseurs par pays, secrets chiffrés, plafond, heures calmes), `notification_settings` (escalade, heure du résumé, fuseau), `user_contacts` (numéros chiffrés, consentement, vérification), `notification_deliveries` (statuts des fournisseurs), `notification_ack_tokens` (liens d'accusé à usage unique, empreinte seulement).
- **Ingestion** : `kobo_connectors` (URL, jeton chiffré, état), `forms` / `form_versions` / champs et choix, `submissions` (partitionnée par mois, colonnes de cycle de vie `root_uuid`, `superseded_by`, `kobo_deleted_at`, `validation_status` ; qualité `delay_hours`, `completeness`, `duplicate_of`, `quality_flags` ; lecture `observed_on` (colonne générée, 0079) ; purge `payload_purged_at` / `payload_purge_kind`), `submission_keys` (non partitionnée : unicité `_uuid`, révisions, signature de doublon), `ingestion_inbox` (corps de webhook en attente, déjà minimisé quand le formulaire est connu et rattaché, 48 h au plus par défaut : `INBOX_FALLBACK_TTL_HOURS`), unités administratives, frontières, `sites`, alias de lieux, quarantaine, journal d'ingestion.
- **Analytics** : `indicators`, agrégats, `indicator_runs`, seuils (destinataires : utilisateurs, rôles ou adresses externes), alertes (`escalated_at`), historique `alert_notifications` en lecture seule depuis 0077, tableaux de bord et widgets ; vue `analytics_observations` (lignes utilisables seulement ; `data` porte aussi `_delay_hours`, `_completeness`, `_complete`, `_duplicate`, `_flags`).
- **Integrations** : modèles de rapport, `report_runs`, cibles et correspondances d'export, tâches d'export, journaux d'IA, jetons du flux de données validées (`feed_tokens`, empreinte seulement) et leur journal d'accès (`feed_access_log`).

Migrations : `packages/db/migrations/`, lues dans l'ordre numérique, réversibles (ADR-0016).

## 6. Sécurité (résumé)

- Sessions côté serveur en base, cookie `HttpOnly`, délais d'inactivité et absolu, mots de passe Argon2, verrouillage et limite de débit à la connexion (ADR-0006).
- Rôles (5) : administrateur, chef de projet, analyste pays, validateur siège, validateur régional (l'enquêteur terrain n'a pas de compte : il saisit dans KoBo) ; permissions par action (`packages/shared/src/permissions.ts`), vérifiées côté serveur ; le menu n'est qu'un indice.
- Journal d'audit en écriture seule pour toute écriture sensible.
- Jeton KoBo chiffré (AES-256-GCM avec `SECRET_KEY`), jamais renvoyé ; secret du webhook en base.
- **Requêtes sortantes** (KoBo, DHIS2, IA) : une seule garde, `packages/db/src/outbound.ts` (ADR-0022). HTTPS seulement (`http` si `ALLOW_INSECURE_OUTBOUND=true`, développement et tests), pas d'identifiants dans l'URL, nom résolu avant chaque appel et refusé s'il pointe vers une adresse privée, de bouclage, lien-local, CGNAT, multidiffusion ou réservée (sauf hôte de `OUTBOUND_ALLOWED_PRIVATE_HOSTS`), redirections jamais suivies. Erreur `422 outbound_refused`.
- **Flux de données validées** : jetons partenaires aléatoires (`mdpf_…`, 256 bits) stockés hachés (SHA-256), présentés en `Authorization: Bearer` (ou en paramètre `key` seulement si le jeton l'autorise), portée par collection et niveau, expiration, révocation immédiate, limite de débit par jeton partagée entre conteneurs (`rate_limits`), réponses en `Cache-Control: private`, aucun lien de pagination ne porte la clé. Données servies : agrégats des lots validés et publiés uniquement, petits effectifs masqués (ADR-0029).
- **Secrets liés à l'origine** : jeton KoBo, secret DHIS2 et clé d'IA ne valent que pour le schéma, l'hôte et le port pour lesquels ils ont été saisis ; changer d'origine sans les ressaisir est refusé (`422 credentials_required`).
- **Fichiers déposés** : modèles de rapport lus avec un plafond d'octets avant l'analyse, archive ZIP contrôlée avant tout analyseur (1000 entrées, 50 Mo décompressés au plus).
- Champs personnels exclus avant stockage ; IA désactivée par défaut et sans données personnelles. **Petits effectifs** masqués côté serveur pour les rapports, l'IA et les exports, avec suppression secondaire (`minCellSize` du projet).
- **Conservation** : purge quotidienne selon la politique du projet (contenus bruts remplacés ou supprimés dans KoBo, minimisation optionnelle, journaux d'IA, notifications, corps de webhook) ; effacement des données d'une soumission sur demande (`docs/runbooks/suppression-et-droit-acces.md`).
- **Audit** : en plus des déclencheurs, rôle applicatif limité à `INSERT, SELECT` sur `audit_events` et copie quotidienne hors base (`AUDIT_EXPORT_DIR`), voir le même runbook.
- En-têtes : `nosniff`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy` (`next.config.ts`) ; HSTS et masquage de version (Apache, `deploy/apache/security-headers.conf`, qui n'émet aucune CSP).
- **Content Security Policy appliquée** (ADR-0026) : `apps/web/proxy.ts` pose sur chaque page une politique avec **nonce par requête** (`script-src 'self' 'nonce-…' 'strict-dynamic'`, pas d'`unsafe-inline` ni d'`unsafe-eval` pour les scripts ; `object-src 'none'`, `base-uri 'self'`, `frame-ancestors 'none'`, `form-action 'self'`, tout le reste sur la même origine, `blob:` pour les ouvriers MapLibre). Les en-têtes CSP et `x-nonce` reçus du client sont écrasés. Résidu accepté : `style-src 'unsafe-inline'` (attributs `style` rendus par React, MapLibre, ECharts), mesuré par une seconde politique stricte en `Report-Only`. Rapports : `POST /api/core/csp-report` (sans session, corps borné, limite de débit, résumé seulement dans les journaux : `csp_violation`). Repli : `CSP_REPORT_ONLY=true` (observation, sans redéploiement de code). Réponses `/api/*` : `default-src 'none'`.

## 7. Environnements

| Environnement | Où | Données | Particularités |
|---|---|---|---|
| Local | poste du développeur, `pnpm dev` | synthétiques | `docs/ops/local-development.md` |
| CI | GitHub Actions, service `postgis:16-3.4` | tests | lint, typecheck, migrations, tests, build, licences ; images publiées sur GHCR pour `main` |
| Démonstration | https://oim-madagascar.carebusinessconsulting.com | synthétiques (`DEMO_MODE=true`) | serveur partagé, `/opt/oim-madagascar`, déployé automatiquement à chaque commit de `main` (ADR-0017) |
| Production OIM | à décider (hébergement, question ouverte) | réelles | `DEMO_MODE=false`, supervision et sauvegardes obligatoires (`docs/roadmap.md`) |
