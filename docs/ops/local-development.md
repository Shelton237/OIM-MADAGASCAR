# Développement local

Le développement se fait directement avec pnpm. Docker ne sert en local qu'à fournir, si on le souhaite, la base PostgreSQL + PostGIS (`pnpm dev:db`). Guide de reprise complet : `docs/transfert/README.md`.

## Prérequis

- Node.js 22 LTS et pnpm (version indiquée par le champ `packageManager` du `package.json` ; `corepack enable` suffit).
- Un PostgreSQL 16 avec l'extension PostGIS, accessible par `DATABASE_URL`. Le plus simple : `pnpm dev:db` (Docker, `deploy/dev/postgis.compose.yml`) crée les bases `mdp` et `mdp_test` avec PostGIS, adresses dans `.env.example` ; `pnpm dev:db:stop` l'arrête (données conservées). Sinon, créer une base vide et activer l'extension : `CREATE EXTENSION IF NOT EXISTS postgis;`.

## Démarrage

```
cp .env.example .env      # puis renseigner DATABASE_URL, SECRET_KEY, etc.
pnpm install
pnpm db:migrate
pnpm dev
```

- Application : http://localhost:3000 ; santé : http://localhost:3000/api/health.
- `pnpm dev` démarre `apps/web` et `apps/worker` via Turborepo.
- Le fichier `.env` est ignoré par git. Aucun secret ni donnée réelle dans le dépôt.

## Variables principales

Voir `.env.example` à la racine : `DATABASE_URL`, `SECRET_KEY`, `APP_BASE_URL`, `DEFAULT_LOCALE`, `KOBO_*`. Le worker (pg-boss) a besoin d'une connexion directe à PostgreSQL (LISTEN/NOTIFY), pas d'une connexion PgBouncer en mode transaction.

Serveur KoBo, DHIS2 ou d'IA sur le poste (adresse `http://localhost:…`) : la garde des requêtes sortantes le refuse par défaut (ADR-0022). Mettre `ALLOW_INSECURE_OUTBOUND=true` et `OUTBOUND_ALLOWED_PRIVATE_HOSTS=localhost,127.0.0.1` dans `.env.local` uniquement. Les tests d'ingestion le font eux-mêmes (`apps/worker/ingestion/test/helpers.ts`).

## Commandes utiles

`pnpm lint`, `pnpm turbo run typecheck`, `pnpm test`, `pnpm build`, `pnpm db:migrate`. La CI exécute la même séquence (`.github/workflows/ci.yml`).

## CI

- `quality` : install (cache pnpm), lint, typecheck, migrations et tests sur un service PostGIS du runner (accès `trust`, conteneur éphémère sans mot de passe), build.
- `licenses` : `pnpm --recursive licenses list --prod --json` puis `.github/scripts/check-licenses.mjs`. Échec si le rapport est vide ou si une dépendance de production est GPL, AGPL ou SSPL ; LGPL, MPL et licences inconnues sont marquées « à revoir » sans bloquer. Rapport en artefact `license-report` (`licenses.md`, `licenses.json`).
- `e2e` : campagne Playwright de bout en bout sur le jeu de démonstration (migrations, `db:seed`, `db:seed-demo`, comptes de démonstration, build, web + worker en arrière-plan, Chromium). Requis. Rapport HTML, traces des échecs et compte rendu daté dans l'artefact `playwright-report` (14 jours). Détail et exécution locale : [../qa/recette-e2e.md](../qa/recette-e2e.md).
- `docker` : après réussite des contrôles, construction des images web, worker et tools. Publication sur GHCR uniquement pour `main`, avec le SHA du commit.
- `Deploy production` : déploiement automatique après une CI réussie sur `main`, sauvegarde PostgreSQL, migrations et healthchecks ; lancement manuel également disponible pour les reprises. Configuration GitHub et serveur : [production-deployment.md](production-deployment.md).

## Dépannage

- `ECONNREFUSED` sur la base : vérifier `DATABASE_URL` et que PostgreSQL écoute.
- `type "geometry" does not exist` : l'extension PostGIS n'est pas activée dans la base.
- `ERR_PNPM_OUTDATED_LOCKFILE` : lancer `pnpm install` et valider `pnpm-lock.yaml`.
- Port 3000 occupé : `PORT=3001 pnpm dev` (ou libérer le port).

## Hypothèses sur le monorepo (à confirmer avec backend-core)

- Scripts racine : `dev`, `build`, `lint`, `test`, `typecheck`, `db:migrate`.
- `apps/web` : route `/api/health` ; `next.config` avec `output: "standalone"` et `outputFileTracingRoot` à la racine.
- `apps/worker` : build vers `dist/index.js` ; point de santé HTTP `/health` sur `WORKER_HEALTH_PORT` (3001 par défaut).
- Racine : `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `packageManager`.
