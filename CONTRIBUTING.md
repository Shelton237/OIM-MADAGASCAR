# Contribuer à MDP

Ce guide s'adresse à toute personne ou équipe qui fait évoluer la plateforme, qu'elle vienne de Care Business Consulting, de l'OIM ou d'un autre prestataire. Il résume les règles ; le détail est dans `CLAUDE.md` (consignes complètes, valables aussi pour une équipe humaine) et dans le guide de reprise `docs/transfert/README.md`.

## 1. Avant de commencer

1. Installer le poste : `docs/transfert/README.md` §2 (environ 30 minutes, base PostGIS fournie par `pnpm dev:db`).
2. Lire `docs/architecture.md`, puis la fiche du domaine touché dans `.claude/agents/` (périmètre de chaque module, même si vous ne travaillez pas avec un assistant).
3. Vérifier dans `CHANGELOG.md` (section « Non publié ») et dans les pull requests ouvertes que le sujet n'est pas déjà en cours.

## 2. Méthode de travail (6 étapes)

Chaque modification, même petite, suit ces étapes. On ne passe pas à la suivante sans ce qu'elle doit produire.

| Étape | Ce qu'on fait | Ce qui doit exister à la fin |
|---|---|---|
| 1. Comprendre | Reproduire le défaut ou préciser le besoin, le relier à l'exigence (`R-…` du cahier des charges) | Critères d'acceptation écrits dans la PR ou le ticket |
| 2. Concevoir | Solution la plus simple ; effets sur la base, l'exploitation, l'OIM ; ADR si le choix engage la suite | Plan court, risques identifiés |
| 3. Tester d'abord | Un test automatique qui échoue sans la modification | Le test |
| 4. Développer | Branche dédiée, petits changements, règles de la §4 | Code + test vert |
| 5. Vérifier | CI complète, relecture | PR verte et relue |
| 6. Livrer et tracer | CHANGELOG, docs, ticket ; fusion sur accord | Version en ligne, documentée |

## 3. Branches, commits, pull requests

- Branche depuis `main` à jour : `feature/<sujet>`, `fix/<sujet>`, `docs/<sujet>`, `release/vX.Y.Z`.
- Commits en anglais, à l'impératif, un titre explicite (« Add the commune level to the map »).
- Une pull request par sujet, avec le gabarit `.github/pull_request_template.md` : quoi et pourquoi, vérifications, déploiement.
- **Dans la même PR** : le code, ses tests, la documentation touchée (`docs/api/`, runbooks), l'entrée du `CHANGELOG.md` dans « Non publié ». Une variable d'environnement nouvelle va dans la rubrique « Exploitation » du CHANGELOG et dans `.env.example` / `deploy/.env.example`.
- **`main` part en production automatiquement** à chaque fusion dont la CI réussit (ADR-0017) : fusion seulement après relecture et accord du responsable du projet. Jamais de `--no-verify`, jamais de réécriture de l'historique partagé.

## 4. Règles du code (non négociables)

- Rien de codé en dur : questionnaires, indicateurs, seuils, adresses, libellés métier passent par la configuration ou la base.
- Aucun secret ni donnée réelle dans le dépôt ; données de test et de démonstration synthétiques.
- Licences permissives uniquement (MIT, Apache-2.0, BSD, ISC) ; la CI bloque GPL, AGPL, SSPL.
- Tout texte d'interface en français et en anglais (`apps/web/messages/`), mêmes clés et mêmes variables.
- Couleurs, espacements, polices : uniquement les jetons de `apps/web/features/shell/styles/tokens.css`.
- Chaque route vérifie la session et les droits côté serveur ; toute écriture sensible est auditée dans la même transaction.
- Migrations SQL additives uniquement (« expand / contract ») et jamais modifiées une fois en production : `.claude/skills/nouvelle-migration/SKILL.md`.
- Langue : code et commentaires en anglais, documents en français.

## 5. Vérifier en local

```bash
pnpm lint && pnpm turbo run typecheck && pnpm test && pnpm build
pnpm e2e        # campagne de bout en bout (Playwright), voir docs/qa/recette-e2e.md
```

La CI de la pull request fait foi : lint, typage, migrations aller-retour, tests sur PostGIS, build, licences, vulnérabilités (dépendances et images Docker), images, campagne de bout en bout.

## 6. Versions

Versionnage sémantique (`CHANGELOG.md`, ADR-0014). On ne choisit pas un numéro au fil de l'eau : tout s'accumule dans « Non publié », puis on fige une version selon `docs/runbooks/publier-une-version.md` (ou `.claude/skills/publier-une-version/SKILL.md`).

## 7. Sécurité

Une vulnérabilité ou une fuite de données se signale en privé au responsable du projet, jamais dans un ticket public ni dans une PR. Procédures : `docs/runbooks/dependances-et-vulnerabilites.md`, `docs/runbooks/suppression-et-droit-acces.md`.
