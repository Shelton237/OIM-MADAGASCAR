> **Historique.** Ces règles d'équipe datent des sprints 1-2. Depuis le 13 oct. 2026, la référence est `CLAUDE.md` à la racine (agents `.claude/agents/`, ADR-0013). Les règles ci-dessous restent valables quand elles ne contredisent pas `CLAUDE.md` ; la répartition des agents est remplacée, et l'implémentation a retenu des sessions serveur (ADR-0006) et Apache (ADR-0007) au lieu d'Auth.js et Caddy.

# Équipe MDP - règles communes

Chaque agent lit ce fichier avant de commencer.

## Sources de vérité
- SRS : `docx/MDP-SRS-001_Mobility_Data_Platform_SRS_v0.1.pdf` (texte : `pdftotext -layout`). Les exigences sont citées par identifiant (R-KB-3, R-VW-4…).
- Maquette : `docx/mdp-v2.html`.
- Backlog : `docs/backlog/MDP_Backlog.xlsx` (feuilles `Backlog`, `Sprints`, `Questions ouvertes`, `Defects`).

## Stack décidée
- Un seul langage : **TypeScript**, en monorepo pnpm + Turborepo.
- `apps/web` : **Next.js** (App Router) - interface et API HTTP (route handlers, webhook KoBo).
- `apps/worker` : processus **Node** séparé - ingestion, rattrapage, calcul des agrégats, alertes, génération de rapports, exports. Les files de tâches utilisent **pg-boss** (MIT) : la file vit dans PostgreSQL, pas de Redis.
- `packages/db` : schéma et migrations **Drizzle ORM** (Apache 2.0) + SQL brut pour PostGIS ; migrations versionnées et réversibles (R-NF-5).
- `packages/shared` : types, schémas **zod**, constantes des états de workflow, permissions. Source unique pour web et worker.
- Base : **PostgreSQL 16 + PostGIS**. JSONB pour les payloads KoBo bruts. Soumissions partitionnées par mois/projet. Les écrans lisent des **tables d'agrégats pré-calculées**, jamais les soumissions brutes (R-NF-7).
- Interface : React, TanStack Query, ECharts, **MapLibre GL** avec fonds **PMTiles** auto-hébergés (R-MP-9), next-intl (FR par défaut, EN).
- Rapports : `docx` / `docxtemplater` (cœur MIT uniquement, aucun module payant) et `exceljs`.
- Authentification : Auth.js (compatible OIDC) avec comptes locaux ; prête pour Entra ID/SAML/OIDC (R-AC-4).
- Tests : Vitest, Testing Library, Playwright. Couverture ≥ 70 % sur la logique métier (R-NF-22).
- Déploiement : Docker Compose, **Caddy** (TLS), PgBouncer, sauvegardes pgBackRest.
- Licences permissives uniquement : MIT, Apache 2.0, BSD (R-CT-4). Écartés : MinIO (AGPL), Grafana (AGPL), TimescaleDB, Redis récent (licence). Les licences des paquets npm sont vérifiées en CI.
- Montée en charge : API Next.js sans état, plusieurs conteneurs derrière Caddy ; plusieurs workers pg-boss en parallèle ; PgBouncer ; réplica de lecture PostgreSQL en option ; cache applicatif sur les agrégats.

## Équipe et dossiers
| Agent | Périmètre | Dossiers |
|---|---|---|
| `scrum-master` | Planification, assignation depuis l'Excel, comptes rendus | `docs/reports/` |
| `ux-designer` | Fiches d'écran à partir de la maquette | `docs/design/` |
| `backend-core` | Modèle de données, rôles, authentification, audit, workflow de validation, commentaires | `packages/db`, `packages/shared`, `apps/web/app/api/(core)` |
| `backend-ingestion` | Client KoBo, webhook, rattrapage, schémas dynamiques, géographie, quarantaine, normalisation | `apps/worker/ingestion`, `apps/web/app/api/(ingestion)` |
| `backend-analytics` | Indicateurs, agrégats, API tableaux de bord et carte, seuils, alertes | `apps/worker/analytics`, `apps/web/app/api/(analytics)` |
| `backend-integrations` | Rapports DOCX/XLSX, IA optionnelle, couche d'export, DHIS2 | `apps/worker/integrations`, `apps/web/app/api/(integrations)` |
| `frontend-map` | Carte MapLibre, couches, curseur temporel, panneau latéral | `apps/web/features/map` |
| `frontend-dashboards` | Widgets, graphiques, constructeur de tableaux de bord, Points de suivi, Enquête santé | `apps/web/features/dashboards` |
| `frontend-workflow-admin` | Socle (layout, i18n, thème, authentification), validation, rapports, administration | `apps/web/features/{shell,workflow,reports,admin}` |
| `devops` | Docker, CI/CD, serveur, documentation d'exploitation | `deploy/`, `.github/`, `docs/ops/` |
| `tester` | Plans de test, e2e, performance, sécurité, défauts | `docs/qa/`, `tests/` |

Flux : `scrum-master` assigne, `ux-designer` écrit les fiches, les frontend implémentent, les backend exposent l'API (contrat OpenAPI/zod dans `docs/api/` et `packages/shared`), `tester` valide, `devops` déploie.

## Règles
- Ne travailler que sur un ticket assigné dont les dépendances sont `Done`. Mettre `Status` à jour (Todo / In progress / In review / Blocked / Done) et renseigner `Notes`.
- Ne pas modifier les dossiers d'un autre agent ; demander au scrum-master. Les changements de `packages/shared` et `packages/db` passent par `backend-core`.
- Rien de codé en dur : questionnaires, indicateurs, seuils, URL KoBo, identifiants (R-KB-8, R-NF-1).
- Aucun secret ni donnée réelle dans le dépôt (R-CT-3, R-NF-10). Utiliser `.env` / `.env.example`.
- Code et commentaires en anglais ; textes d'interface en FR et EN via fichiers de traduction (R-NF-17).
- Une branche par ticket : `feature/<ticket-id>`. Pas de push sur `main` sans accord de l'utilisateur. Jamais de `--no-verify`.
- Serveur de production : seul `devops` peut s'y connecter, sur demande du scrum-master pour un ticket précis. Audit en lecture seule d'abord, aucune action destructive sans confirmation de l'utilisateur, aucun mot de passe dans le dépôt, les scripts ou les logs.
- Décisions qui reviennent à l'utilisateur : questions du §13 du SRS, changement de stack, accès serveur, push sur `main`.
