# Recette de bout en bout automatisée (Playwright)

Réponse au constat B10 de l'audit du 1er novembre 2026 (« aucune validation de bout en bout de la version courante »). La campagne tourne dans la CI à chaque PR et sur `main` (job `e2e` de `.github/workflows/ci.yml`, **requis**), sur le **jeu de démonstration synthétique** (`docs/ops/demo-data.md`), avec les quatre comptes de démonstration (administrateur, chef de projet, analyste pays, validateur siège) et l'analyste de développement d'un autre projet. Elle devient la trace de recette datée de chaque version (§4).

Code : `apps/web/e2e/` (scénarios `*.spec.ts`, `fixtures.ts`, `support/`), configuration `apps/web/playwright.config.ts`. Chromium seul, un seul processus (les scénarios partagent une base), trace, capture et vidéo conservées seulement en cas d'échec, rapports « liste », HTML et JSON (`apps/web/playwright-report/`).

Dépendances de développement : `@playwright/test` (Apache-2.0) et `@axe-core/playwright` (MPL-2.0 : licence faible, classée « à revoir » sans blocage par `check-licenses.mjs`, et hors du contrôle `--prod` de la CI ; elle n'entre pas dans les images).

## 1. Scénarios

| Fichier | Scénarios | Comptes |
|---|---|---|
| `auth.spec.ts` | accès anonyme refusé (pages → `/login?next=…`, API → 401) ; mauvais mot de passe (message unique) ; connexion, rôle affiché, déconnexion par le menu ; session révoquée côté serveur traitée comme expirée (`/login?reason=expired`) | analyste, validateur |
| `isolation.spec.ts` | l'analyste de la démo ne voit que son projet ; un analyste d'un autre projet n'obtient rien du projet de démo (liste vide, 404 sur un lot, 404 sur une transition, sélecteur de projet et liste de validation sans le lot) ; le chef de projet ne voit pas les lots provisoires | analyste, chef de projet, analyste dev (`db:seed`) |
| `dashboard.spec.ts` | chiffres clés non vides, carte et sa vue tableau ; bascule FR/EN depuis le menu utilisateur (`lang`, libellés) ; thème sombre appliqué et conservé après rechargement | analyste |
| `fmp-fms.spec.ts` | Points de suivi : point par défaut, « Total des entrées » égal à `GET /api/analytics/sites/:id/kpis`, changement de point ; Enquête santé : nombre de répondants égal à `GET /api/analytics/survey/:id/summary`, filtre par point | analyste |
| `validation.spec.ts` | circuit à **deux niveaux** (version courante) : soumission au siège par l'analyste, commentaire, validation par le validateur siège (dialogue de confirmation), publication par le chef de projet, historique ; refus côté serveur d'une transition interdite (403), invalide (409) ou invisible (404) ; écran visible pour chaque rôle | analyste, validateur, chef de projet |
| `reports.spec.ts` | catalogue des champs, téléchargement des modèles d'exemple Word et PowerPoint (archives Office valides) ; génération d'un rapport Word sur le modèle de démo par le worker et téléchargement ; « Inclure les données provisoires » annonce la mention « Brouillon » et filigrane l'aperçu | analyste |
| `admin-forms.spec.ts` | import du XLSForm synthétique FMR (`apps/worker/ingestion/test/fixtures/xlsform/`), formulaire marqué **Hors ligne**, second import reconnu identique ; un rôle projet n'ouvre pas l'administration et l'import lui est refusé (403) | administrateur, analyste |
| `screens.spec.ts` | parcours des écrans réorganisés d'après les maquettes du 25 nov. 2026, sur le projet de démonstration qui a des rounds : Accueil, Projets, Tableau de bord, Carte, Flux et analyses, Points de suivi, Données, Administration, Seuils, Utilisateurs (chaque écran doit montrer son titre ; captures jointes au rapport) ; Données : soumissions listées, détail de réception, onglet des formulaires ; route d'utilisation des données sur les formulaires de démonstration ; Flux et analyses : totaux et tableau par point ; Rapports : barre, sections, aperçu chargé, préparation, diffusion ; Validation : lots, actions du lot, lien vers les rapports ; Carte : période à deux dates | administrateur |
| `accessibility.spec.ts` | axe-core (WCAG 2.1 A/AA) sur 8 écrans : connexion, tableau de bord, flux et analyses, points de suivi, enquête santé, validation, rapports, formulaires ; **les violations sérieuses et critiques font échouer** la campagne, les mineures et modérées sont jointes au rapport (`axe-*.json`) ; exception documentée dans le fichier (`NON_BLOCKING_RULES`) : `color-contrast`, dette connue relevée par la première campagne (sous-titre de la connexion #7d85a0 sur blanc 3,66 ; puces pressées des points de suivi blanc sur #3f8e8b 3,85 ; texte d'état de la validation #5f6f84 sur #e6ecfb 4,33), jointe au rapport (`axe-*-known-debt.json`) et annotée, à retirer de la liste quand l'agent design-system aura corrigé les jetons ; largeur 360 px sans défilement horizontal, barre de navigation basse et panneau « Contexte » ; lien d'évitement et focus visible au clavier | analyste, validateur, administrateur, anonyme |

Sélecteurs : rôles et noms accessibles (`getByRole`, `getByLabel`) ; les libellés sont lus dans `apps/web/messages/` (`support/messages.ts`), jamais recopiés. Deux noms accessibles ont été ajoutés pour cela (`role="group" aria-label` sur les cartes de chiffres clés du tableau de bord et des points de suivi).

Non couvert, à dessein ou faute de levier : expiration par délai d'inactivité réel (la politique minimale est de 1 min, non pilotable par variable d'environnement : le scénario révoque la session côté serveur et vérifie le traitement « session expirée ») ; circuit de validation à trois niveaux (PR #17, à étendre après fusion) ; génération PDF (convertisseur externe absent de la CI) ; envoi d'e-mails ; connecteur KoBo réel ; WebGL (la carte est vérifiée par sa vue tableau et son rendu SVG).

## 2. Lancer en local

Prérequis : `docs/ops/local-development.md` (PostgreSQL + PostGIS, `pnpm install`). Première fois : `pnpm --filter @mdp/web exec playwright install --with-deps chromium`.

```bash
# 1. Base, données de démonstration, comptes (mots de passe écrits dans des fichiers ignorés par git, jamais affichés)
pnpm db:migrate
pnpm db:seed                                   # projets hiv / mpox et comptes de développement -> .env.local
DEMO_SEED=1 pnpm db:seed-demo                  # projet « Surveillance Mpox - points d'entrée (démo) »
DEMO_SEED=1 DEMO_USERS_FILE=$PWD/.e2e-accounts.tsv pnpm --filter @mdp/db exec tsx scripts/seed-demo-users.ts

# 2. Application (deux terminaux, ou pnpm dev) ; LOGIN_RATE_LIMIT_MAX élevé car la campagne se connecte souvent
LOGIN_RATE_LIMIT_MAX=1000 pnpm --filter @mdp/web build && LOGIN_RATE_LIMIT_MAX=1000 pnpm --filter @mdp/web exec next start -p 3000
pnpm --filter @mdp/worker build && node apps/worker/dist/index.js

# 3. Campagne, rapport HTML, compte rendu
E2E_ACCOUNTS_FILE=$PWD/.e2e-accounts.tsv pnpm e2e
pnpm --filter @mdp/web e2e:report
pnpm e2e:summary                                # docs/qa/recettes/<version>-<date>.md
```

Variables : `E2E_BASE_URL` (défaut `http://localhost:3000`), `E2E_ACCOUNTS_FILE` (défaut `.e2e-accounts.tsv` à la racine), `E2E_ENV_FILE` (défaut `.env.local`, pour `DEV_ANALYST_EMAIL` / `DEV_ANALYST_PASSWORD` ; absents, le scénario d'isolation croisée est ignoré et le dit). Un seul fichier : `pnpm e2e -- auth.spec.ts` ; mode pas à pas : `pnpm e2e -- --ui` ou `--debug`.

Le scénario de validation déplace un vrai lot provisoire de la démo (soumis → validé → publié). Après plusieurs passages locaux, quand il ne reste plus de lot provisoire ni en revue, il s'ignore et l'indique ; pour repartir du jeu initial : `DEMO_SEED=1 pnpm db:seed-demo -- --reset` puis le seed à nouveau (le seed seul conserve l'état d'un lot modifié par un utilisateur). Dans la CI, la base est neuve à chaque exécution.

## 3. Lire un échec

- Rapport HTML : artefact `playwright-report` de l'exécution (14 jours), ou `pnpm --filter @mdp/web e2e:report` en local : trace (pas à pas, réseau, console), capture et vidéo de chaque échec.
- Annotations : `gh api repos/CARE-BUSINESS-CONSULTING/oim-madagascar/check-runs/<job_id>/annotations` ; artefact : `gh run download <run_id> -n playwright-report`.
- Journaux du serveur web et du worker de la CI : `logs/` dans le même artefact.
- Le résumé de l'exécution (onglet *Summary* du job) contient le compte rendu généré (§4).

## 4. Archiver la recette d'une version

Le script `scripts/e2e-summary.mjs` transforme le rapport JSON de Playwright en compte rendu Markdown daté : verdict, version, commit, exécution, durée, tableau par fichier et par scénario, échecs et scénarios ignorés.

Au moment de figer une version (`docs/runbooks/publier-une-version.md`, étape « archiver la recette E2E ») :

```bash
gh run download <run_id_de_la_CI_de_main> -n playwright-report -D /tmp/pw   # exécution verte du commit de la version
node scripts/e2e-summary.mjs --input /tmp/pw/apps/web/playwright-report/results.json \
  --version X.Y.Z --date AAAA-MM-JJ --commit <sha> \
  --run-url https://github.com/CARE-BUSINESS-CONSULTING/oim-madagascar/actions/runs/<run_id>
git add docs/qa/recettes/X.Y.Z-AAAA-MM-JJ.md
```

Le fichier `docs/qa/recettes/<version>-<date>.md` est versionné avec la PR de publication : c'est la preuve de recette de la version. Une campagne lancée en local (`pnpm e2e:summary`) produit le même fichier, avec « poste local » comme environnement ; la recette manuelle complémentaire (parcours visuel, captures) reste consignée dans `docs/qa/<date>.md`.

## 5. Entretien

- Un nouvel écran ou un nouveau comportement reçoit son scénario dans le même fichier de domaine, avec des sélecteurs par rôle et nom accessible ; un écran qui n'en offre pas reçoit le nom accessible manquant (jamais un `data-testid`).
- Un libellé modifié dans `apps/web/messages/` n'exige aucune modification des tests, qui lisent les messages.
- Si la durée du job dépasse 10 minutes de façon durable, déplacer les scénarios non critiques (accessibilité complète, rapports) vers une exécution planifiée (`schedule`) et garder ici connexion, isolation, tableau de bord et validation.
