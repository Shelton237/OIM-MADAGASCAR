# MDP — Mobility Data Platform (OIM Madagascar) · consignes pour les agents

Ce fichier est lu au début de chaque session de développement. Il suffit, avec les documents qu'il cite, pour reprendre le projet **sans poser de question**, même après des mois ou des années. S'il devient faux, le corriger fait partie de la tâche en cours.

Version courante : voir `CHANGELOG.md` (1.5.0 au 7 nov. 2026). Langue des documents : français. Langue du code et des commentaires : anglais.

## 1. Le produit en bref

Plateforme de données de mobilité pour l'OIM Madagascar (programme DTM, financement Pandemic Fund) :

- ingestion des formulaires **KoboToolbox** (webhook temps réel et rattrapage planifié) ;
- **workflow de validation** mission ↔ siège (Genève) : lots, états, commentaires, historique ;
- tableaux de bord, carte, « Points de suivi » (FMP), « Enquête santé » (FMS), seuils et alertes ;
- rapports Word/Excel à partir de modèles, IA optionnelle, export (DHIS2 en premier connecteur).

Client : OIM Madagascar (interlocutrice : Sophie Razanakolona). Maître d'œuvre : Care Business Consulting (Fabrice Kouomou Mouafo). Cahier des charges : `docx/MDP-SRS-001_Mobility_Data_Platform_SRS_v0.1.pdf` (lire avec `pdftotext -layout`) ; les exigences sont citées par identifiant (R-KB-3, R-VW-1, R-NF-15…).

Instance en ligne (démonstration, données synthétiques) : https://oim-madagascar.carebusinessconsulting.com

## 2. Qui fait quoi (décision ADR-0013)

| Acteur | Rôle |
|---|---|
| Fabrice | Priorités, validation, relation OIM. Décide de tout ce qui est listé au §8. |
| Agent de développement (cette session) | Code, tests, docs, CHANGELOG, montée de version, pull requests. Ne déploie pas. |
| Saturin (ClickUp « saturin penlap ») | Revue de code des PR, déploiement, serveur, supervision, sauvegardes. Ne développe pas. |

Suivi : ClickUp, espace de travail « Workspace » (id `1200450000017457`), dossier « MDP — Mobility Data Platform (OIM Madagascar) » (id `1200450000086532`), listes `00` à `08`. Document de référence : « MDP — Contre-analyse technique et feuille de route (oct. 2026) », repris dans `docs/roadmap.md`.

## 3. Stack (ne pas changer sans ADR)

- **TypeScript partout**, monorepo **pnpm** (version dans `packageManager`) + **Turborepo**, Node.js ≥ 22.
- `apps/web` : **Next.js** App Router (interface + API HTTP), React, TanStack Query, ECharts, MapLibre GL, **next-intl** (FR par défaut, EN).
- `apps/worker` : processus Node séparé, files **pg-boss** dans PostgreSQL (pas de Redis). Domaines : `core`, `ingestion`, `analytics`, `integrations`.
- `packages/db` : **Drizzle ORM** + SQL brut (PostGIS), migrations `packages/db/migrations/NNNN_nom.{up,down}.sql`, sessions, audit, workflow.
- `packages/shared` : types, schémas **zod**, permissions, états du workflow, schéma d'environnement. Aucune dépendance base ou réseau.
- Base : **PostgreSQL 16 + PostGIS**, soumissions partitionnées, les écrans lisent des agrégats pré-calculés (ADR-0005).
- Production : Docker Compose sur un serveur partagé, Apache de l'hôte en frontal (ADR-0007). **Livraison continue** : chaque commit de `main` dont la CI réussit est publié sur GHCR et déployé automatiquement (ADR-0017).

Architecture détaillée : `docs/architecture.md`.

## 4. Règles non négociables

1. **Rien de codé en dur** : questionnaires, indicateurs, seuils, URL KoBo, identifiants, libellés métier passent par la configuration ou la base (R-KB-8, R-NF-1, ADR-0004).
2. **Aucun secret ni donnée réelle dans le dépôt** (R-CT-3, R-NF-10). `.env` local, `.env.example` documenté. Données de test et de démo : synthétiques.
3. **Licences permissives uniquement** (MIT, Apache-2.0, BSD, ISC). GPL/AGPL/SSPL bloquées par la CI (ADR-0003). Grafana et MinIO sont exclus.
4. **Tout texte d'interface en FR et EN** via `apps/web/messages/` (une partie par domaine dans `messages/parts/`). Mêmes clés et mêmes variables ICU dans les deux langues : `features/shell/i18n.test.ts` le vérifie. Ne pas commencer une branche ICU par un mot (`=0 {Aucune…}`) : le test compare les premiers mots.
5. **Design** : couleurs, espacements, rayons, polices uniquement via les jetons de `apps/web/features/shell/styles/tokens.css`. Règle anti-dérive : `docs/design-system.md`.
6. **Accessibilité** (R-NF-20) : la couleur ne porte jamais seule une information ; nom accessible explicite sur les contrôles ; focus visible.
7. **Sécurité des routes** : chaque route vérifie la session et `can()` côté serveur (`@mdp/db/http`). Toute écriture sensible appelle `recordAudit` dans la même transaction.
8. **Données personnelles** (R-NF-15) : les champs exclus d'un formulaire (`normalisation.excludeFields`) sont retirés avant stockage (ADR-0011). Ne jamais journaliser un jeton, un mot de passe ou une charge utile complète.
9. **Lignes utilisables** : toute lecture directe de `submissions` filtre `superseded_by IS NULL AND kobo_deleted_at IS NULL` (ADR-0010).
10. **Imports** : les routes API importées aussi par les tests du worker n'utilisent pas l'alias `@/` (chemin relatif), sinon les tests du worker échouent.

## 5. Interdits

- Pas de push ni de fusion sur `main` sans accord de Fabrice : **`main` part en production automatiquement** (ADR-0017). Pas de `--no-verify`, pas de réécriture de l'historique partagé.
- Pas de connexion au serveur de production ni d'action destructive sur une base : c'est le rôle de Saturin, avec la procédure de `docs/runbooks/`.
- Ne pas affirmer qu'un test est passé si on n'a pas pu l'exécuter : dire que seule la CI de la PR fait foi.
- Ne pas modifier le périmètre d'un autre agent sans le dire (voir §7).
- Ne pas renuméroter une migration existante ; ne jamais modifier une migration déjà appliquée en production : en écrire une nouvelle.
- **Migrations « expand / contract »** : les migrations s'exécutent pendant que l'ancienne version de `web` et `worker` tourne encore (`deploy.sh`), et un retour arrière redémarre l'ancien code sur le nouveau schéma. Une migration ne fait donc qu'**ajouter** (colonne nullable ou avec défaut, table, index, vue compatible) ; renommer, supprimer, rendre `NOT NULL` ou changer un type se fait en deux versions : (1) ajouter et écrire des deux côtés, (2) une version plus tard, quand plus aucun code déployé ne lit l'ancien élément, le retirer. Chaque transaction de migration a `lock_timeout` 5 s et `statement_timeout` 15 min (`MIGRATION_LOCK_TIMEOUT`, `MIGRATION_STATEMENT_TIMEOUT`) : une réécriture de grosse table (`ALTER ... TYPE`, colonne générée stockée) se signale dans la PR et le CHANGELOG (créneau calme).
- Ne pas mentionner d'outil d'IA dans le code ou les commentaires (les fichiers de consignes `CLAUDE.md`, `.claude/agents/` et `.claude/skills/` sont l'exception, ADR-0013).

## 6. Façon de travailler (chaque tâche)

1. Lire ce fichier, puis la fiche de l'agent concerné (`.claude/agents/`), puis les docs du domaine. Toute modification suit la méthode en 6 étapes (`.claude/skills/methode-6-etapes/SKILL.md`, résumée dans `CONTRIBUTING.md`).
2. Branche : `feature/<sujet>` ou `fix/<sujet>` depuis `main` à jour.
3. Code **+ tests + docs (`docs/api/`, runbooks si l'exploitation change) + entrée `CHANGELOG.md` (section « Non publié »)** dans la même PR.
4. Commits en anglais, impératif, une ligne de titre explicite. Terminer par les lignes d'attribution demandées par la session.
5. Pousser la branche, ouvrir la PR (gabarit `.github/pull_request_template.md`), attendre la **CI verte** (lint, typecheck, migrations, tests sur PostGIS, build, licences, images Docker).
6. Saturin relit ; Fabrice accorde la fusion, qui **déploie** (`docs/runbooks/deploiement.md`). Une variable nouvelle doit être ajoutée au serveur avant la fusion : l'écrire dans la rubrique « Exploitation » du CHANGELOG et le signaler dans la PR. Pour figer un numéro de version : `docs/runbooks/publier-une-version.md`.
7. Ce qui reste à faire ou à décider : tâche ClickUp dans la bonne liste, jamais seulement dans la conversation.

Si le registre npm est inaccessible dans la session (cas fréquent en environnement isolé) : écrire le code avec soin, utiliser la CI de la PR comme vérification, et lire les annotations d'échec avec `gh api repos/CARE-BUSINESS-CONSULTING/oim-madagascar/check-runs/<job_id>/annotations` (les journaux bruts ne sont pas téléchargeables).

## 7. Agents de développement (`.claude/agents/`)

Périmètres disjoints pour pouvoir travailler en parallèle (worktrees) sans conflit.

| Agent | Périmètre principal |
|---|---|
| `data-core` | `packages/db` (schéma, migrations, sessions, audit, workflow, lots), `packages/shared`, routes `(core)`. Point de passage obligé pour tout changement de `db`/`shared`. |
| `ingestion` | `apps/worker/ingestion`, routes `(ingestion)`, console `features/admin/{kobo,geo}` côté contrat. KoBo, normalisation, géographie, quarantaine, cycle de vie. |
| `analytics` | `apps/worker/analytics`, routes `(analytics)`. Indicateurs, agrégats, seuils, alertes, API tableaux de bord et carte. |
| `workflow-reports` | `apps/web/features/{workflow,reports}`, `apps/worker/integrations`, routes `(integrations)`, `apps/worker/core`. Validation, lots, rapports, exports, DHIS2, notifications. |
| `design-system` | `apps/web/features/shell/styles/`, `features/shell/ui/`, `docs/design-system.md`, `docs/design/`. Seul à modifier les jetons. |
| `frontend` | `apps/web/features/{shell,dashboards,map,admin}` (hors styles/ui du socle), `apps/web/app/` pages. Assemble les écrans avec les composants et jetons. |
| `reviewer-qa` | Transverse, lecture seule sur le code applicatif ; écrit des tests, `docs/qa/`. Revue, sécurité, performance, avant la revue de Saturin. |

L'exploitation (`deploy/`, `.github/`, `docs/ops/production-deployment.md`) est le domaine de Saturin : l'agent n'y touche que sur demande, en PR, sans casser le pipeline (`node --test .github/scripts/deploy.test.mjs`). Les runbooks (`docs/runbooks/`) sont tenus à jour par l'agent.

Plages de numéros de migration : 0001–0019 core, 0020–0039 ingestion (historique), 0040–0059 analytics, 0060–0069 integrations, 0070+ pour les nouvelles migrations, numérotées dans l'ordre de création (ADR-0016).

## 8. Décisions qui reviennent à Fabrice

Questions ouvertes du §13 du SRS, changement de stack ou de licence, accès au serveur, fusion sur `main` (= mise en production), tout ce qui engage l'OIM (données, champs personnels, règles de validation), coûts récurrents (hébergement, API d'IA, messagerie).

## 9. Commandes

```bash
pnpm install
pnpm dev                       # web + worker
pnpm lint && pnpm turbo run typecheck && pnpm test && pnpm build
pnpm db:migrate                # db:rollback pour annuler la dernière
DEMO_SEED=1 pnpm db:seed-demo  # jeu de démonstration (synthétique) ; --reset pour le retirer
```

Environnement : `.env.example` (local) et `deploy/.env.example` (serveur). Tests d'intégration : `DATABASE_URL_TEST` (nom de base contenant « test », vidée à chaque exécution).

## 10. Où trouver quoi

| Besoin | Document |
|---|---|
| Vue d'ensemble, flux, modules | `docs/architecture.md` |
| Pourquoi tel choix | `docs/decisions/` (ADR, un fichier par décision) |
| Feuille de route, priorités P1/P2/P3, risques | `docs/roadmap.md` |
| Contrats d'API | `docs/api/*.md` |
| Écrans (fiches) et charte | `docs/design/`, `docs/design-system.md`, maquette `docx/mdp-v2.html` |
| Procédures (déployer, publier, KoBo jour J, sinistre, référentiel géo) | `docs/runbooks/` |
| Exploitation de référence, démo, dev local | `docs/ops/` |
| Ce qui a changé et pourquoi | `CHANGELOG.md` |
| Recettes et tests manuels | `docs/qa/` |
| Backlog historique | `docs/backlog/MDP_Backlog.xlsx` |
| Reprise par une autre équipe, règles de contribution | `docs/transfert/`, `CONTRIBUTING.md` |
| Procédures réutilisables (méthode en 6 étapes, nouvelle migration, publier une version, prise en main) | `.claude/skills/` |
| Index complet de la documentation | `docs/README.md` |

## 11. Programme MDP–DHIS2 : équipe spécialisée pré-ateliers (novembre 2026)

Pour préparer le module d'interopérabilité DHIS2 **sans accès au ministère ni données réelles**, la session Claude Code principale peut orchestrer une équipe de **20 agents** : les 7 agents historiques (§7) et 13 experts complémentaires (`delivery-lead`, `business-analyst`, `solution-architect`, `dhis2-specialist`, `dtm-data-governance`, `devops-sre`, `security-engineer`, `privacy-officer`, `ux-product-designer`, `integration-qa`, `performance-engineer`, `documentation-trainer`, `release-manager`).

**Mode d'emploi** : `docs/mission-dhis2/TEAM.md` (rôles et responsabilités), `BOARD.md` (tâches MDH-xx), `DECISIONS.md` (décisions externes), `MEETING-PACK.md`. Depuis Claude Code, invoquer le skill `/mdp-dhis2-team` (source : `.claude/skills/mdp-dhis2-team/SKILL.md`) après l'avoir chargé dans la branche de travail.

- Le **Claude Code principal** organise la délégation; un sous-agent ne se suppose pas capable de lancer les autres ni de travailler sans session active. La simple création de ces fichiers ne planifie aucune exécution.
- La propriété des fichiers du §7 demeure prioritaire pour les changements de code. Les nouveaux agents sont responsables du cadrage spécialisé, des propositions, tests ciblés et revues, pas d'une seconde implémentation concurrente.
- **Saturin reste responsable de l'exploitation**, les déploiements et réglages du serveur. La DG garde l'accord de fusion, tout engagement envers l'OIM et tout envoi réel vers DHIS2 national.
- Pas de `main`, pas de changement de configuration nationale, pas de données réelles, pas d'activation de suppression distante et aucun déploiement automatique en phase pré-ateliers.
