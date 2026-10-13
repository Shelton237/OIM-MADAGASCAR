> **Historique.** Règles de coordination du sprint 2. Remplacées par `CLAUDE.md` (ADR-0013) ; numérotation des migrations : ADR-0016. L'interdiction des fichiers de consignes d'outils ne s'applique plus à `CLAUDE.md` et `.claude/agents/`.

# Sprint 2 - règles de coordination (7 développeurs en parallèle)

Tous travaillent dans le même dossier, sans commit ni push : le scrum-master (ou l'utilisateur) commite.

## Propriété des tables et des migrations
Les migrations SQL sont dans `packages/db/migrations/` (`NNNN_nom.up.sql` / `.down.sql`, réversibles). Chaque agent utilise **uniquement sa plage de numéros** :

| Agent | Plage | Tables |
|---|---|---|
| backend-core | 0002–0019 | datasets, dataset_submissions (lien vers `submissions`), comments, transitions de workflow, notification_preferences |
| backend-ingestion | 0020–0039 | forms, form_versions, submissions (partitionnée), admin_units, sites, location_aliases, quarantaine, ingestion_logs |
| backend-analytics | 0040–0059 | indicators, aggregates, thresholds, alerts, dashboards, widgets |
| backend-integrations | 0060–0079 | report_templates, report_runs, export_targets, export_mappings, export_jobs |

Les tables d'un autre agent ne sont pas modifiées : demander au scrum-master. Une clé étrangère vers une table d'un autre agent n'est ajoutée que si cette table existe déjà ; sinon, la migration est écrite sans clé et le rapport le signale. Le runner de migrations lit les fichiers par ordre numérique ; ne renumérote jamais.

`packages/db/src/schema.ts` : chaque agent ajoute ses tables dans un fichier à lui (`schema-<zone>.ts`) ré-exporté par une ligne dans `schema.ts`.
`packages/shared/src/` : chaque agent crée son fichier (`<zone>.ts`) et ajoute une seule ligne d'export dans `index.ts`.

## Contrats d'API
- Les propositions d'endpoints sont dans `docs/design/*.md`. Les agents backend les suivent et publient **tôt** (dans leurs premières étapes) `docs/api/<zone>.md` : ingestion, workflow (core), analytics, integrations.
- Les agents frontend codent contre `docs/api/` quand il existe, sinon contre les propositions des fiches, avec des mocks MSW. Les routes réelles sont dans `apps/web/app/api/(<zone>)/`.
- Toute route vérifie la session et `can()` côté serveur (helpers de `@mdp/db/http`). Toute écriture sensible appelle `recordAudit` dans la même transaction.

## Installation de dépendances
`pnpm` n'est pas installé globalement : `npx -y pnpm@12.9.1 ...`. Installer une dépendance seulement dans son propre paquet (`--filter`), licence MIT, Apache 2.0 ou BSD. Si le lockfile est modifié par un autre agent en même temps, relancer l'installation.

## Interdits
Pas de Docker, pas de connexion au serveur de production, pas de commit ni push, pas de suppression ni de réécriture des fichiers d'un autre agent, aucune mention d'un outil d'IA dans le code, les commentaires ou la documentation (supprimer tout fichier de règles généré automatiquement par un outil). Données de test : uniquement synthétiques.

## Tests
Vitest. La base de test : `DATABASE_URL_TEST` (le nom doit contenir « test »). Si aucune base n'est disponible, un PostgreSQL embarqué temporaire (sans Docker) peut être utilisé comme l'a fait backend-core ; l'arrêter ensuite. Ne jamais toucher à la base de production.

## Rapport final
Fichiers créés, commandes, ce qui est testé et non testé, écarts avec les fiches de design et le SRS, besoins vis-à-vis d'un autre agent.
