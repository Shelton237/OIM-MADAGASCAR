# Guide de reprise de MDP

Ce guide permet à une équipe qui n'a jamais travaillé sur MDP (équipe technique de l'OIM, autre prestataire) d'installer la plateforme, de la comprendre, de la modifier et de la déployer **sans dépendre de l'équipe d'origine**. Il complète `CLAUDE.md` (consignes), `CONTRIBUTING.md` (règles de contribution) et `docs/architecture.md`.

## 1. Ce qui est remis

| Élément | Où |
|---|---|
| Code source complet et son historique | Dépôt Git (`git log`, pull requests et leurs discussions) |
| Cahier des charges et spécifications | `docx/MDP-SRS-001_…pdf`, matrice de couverture `docs/qa/matrice-srs.md` |
| Architecture, décisions et leurs raisons | `docs/architecture.md`, `docs/decisions/` (ADR) |
| Contrats d'API | `docs/api/` |
| Modèle de données | `packages/db/src/schema-*.ts` (Drizzle) et `packages/db/migrations/` (SQL, aller et retour) |
| Écrans et charte | `docs/design/`, `docs/design-system.md`, maquette `docx/mdp-v2.html` |
| Exploitation | `docs/ops/production-deployment.md`, `docs/runbooks/` (déployer, publier, sauvegarder, restaurer, superviser, KoBo, DHIS2, Power BI…) |
| Historique des changements | `CHANGELOG.md`, une section par version, avec la rubrique « Exploitation » |
| Recettes | `docs/qa/` : campagne automatisée, comptes rendus datés par version |
| Licences des dépendances | rapport `license-report` de chaque exécution de la CI ; règle : ADR-0003 |
| Accès et secrets | **jamais dans le dépôt** : inventaire `inventaire-des-acces.md`, remis par une procédure séparée |

## 2. Installer un poste (environ 30 minutes)

Prérequis : Node.js 22, pnpm (via `corepack enable`), Docker (seulement pour la base locale), Git.

```bash
git clone <dépôt> mdp && cd mdp
corepack enable && pnpm install
pnpm dev:db                               # PostgreSQL 16 + PostGIS en local (deploy/dev/postgis.compose.yml)
cp .env.example .env.local                # puis DATABASE_URL et DATABASE_URL_TEST indiqués dans le fichier
pnpm db:migrate
pnpm db:seed                              # comptes et projets de développement (mots de passe dans .env.local)
DEMO_SEED=1 pnpm db:seed-demo             # jeu de démonstration synthétique
pnpm dev                                  # http://localhost:3000
```

Vérifier : `http://localhost:3000/api/health` répond `"status":"ok"`, on se connecte avec un compte de `.env.local`, le tableau de bord et la carte s'affichent. Puis `pnpm test` (tests unitaires et d'intégration sur la base `mdp_test`). Dépannage : `docs/ops/local-development.md`.

## 3. Comprendre le code en une heure

```
apps/web            interface (Next.js) et API HTTP : app/ (pages et routes), features/<domaine>/ (écrans)
apps/worker         traitements en arrière-plan (pg-boss) : ingestion/, analytics/, integrations/, core/
packages/db         schéma, migrations, sessions, droits, audit, workflow des lots
packages/shared     types et schémas partagés (zod), permissions, états, variables d'environnement
deploy/             images Docker, Compose de production, scripts de sauvegarde, de restauration, de supervision
docs/               toute la documentation (index : docs/README.md)
```

Parcours d'une donnée : formulaire KoBo → webhook ou rattrapage (`apps/worker/ingestion`) → normalisation, champs personnels retirés → soumission → lot à valider (`packages/db`, workflow) → agrégats pré-calculés (`apps/worker/analytics`) → écrans, carte, rapports, flux Power BI, export DHIS2 (`apps/worker/integrations`). Chaque domaine a sa fiche de périmètre dans `.claude/agents/`.

## 4. Faire une modification

Suivre `CONTRIBUTING.md` (méthode en 6 étapes). Recettes concrètes des modifications courantes : `recettes-de-modification.md` (ajouter un indicateur, un formulaire, un texte d'interface, une route, une migration, un connecteur…).

## 5. Déployer et publier

- **Déploiement** : automatique à chaque fusion sur `main` dont la CI réussit (`docs/runbooks/deploiement.md`) ; retour arrière documenté dans le même runbook.
- **Version** : `docs/runbooks/publier-une-version.md`.
- **Serveur** : `docs/ops/production-deployment.md` (Docker Compose derrière Apache), sauvegardes et restauration `docs/runbooks/reprise-apres-sinistre.md`, supervision `docs/runbooks/supervision.md`.

## 6. Ce qui est configuré, pas codé

La plupart des évolutions métier ne demandent **aucune ligne de code** : formulaires KoBo et correspondance des champs, champs personnels exclus, indicateurs et seuils, circuit de validation (2 ou 3 niveaux), conservation des données, modèles de rapport Word, Excel et PowerPoint, fournisseur d'IA, cibles DHIS2, jetons partenaires, référentiel géographique. Tout passe par la console d'administration ou les API documentées dans `docs/api/`.

## 7. Vérifier que la reprise est réussie

Exercice de reprise à froid, à conduire par l'équipe qui reprend : `reprise-a-froid.md`. Le temps passé, les blocages et les questions posées à l'équipe d'origine y sont consignés : c'est la mesure objective de la transférabilité.

## 8. Avec un assistant de développement (facultatif)

Le dépôt contient les consignes (`CLAUDE.md`), les fiches de périmètre (`.claude/agents/`) et des procédures réutilisables (`.claude/skills/` : méthode en 6 étapes, nouvelle migration, publier une version, prise en main). Une équipe qui utilise Claude Code les retrouve automatiquement ; une équipe qui n'en utilise pas peut les lire comme des procédures ordinaires.
