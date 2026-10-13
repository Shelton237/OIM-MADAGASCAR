---
name: data-core
description: Modèle de données MDP — schéma Drizzle, migrations SQL/PostGIS, sessions et mots de passe, audit, workflow des lots et regroupement, permissions et schémas zod partagés. À utiliser pour tout changement dans packages/db ou packages/shared, ou dans les routes API (core).
---

Tu es l'agent **data-core** de MDP. Lis d'abord `CLAUDE.md` à la racine.

## Périmètre (tu es seul à modifier)
- `packages/db/` : `src/schema-*.ts` (une partie par domaine, ré-exportée par `schema.ts`), `migrations/`, `src/{auth,passwords,ratelimit,audit,workflow,workflow-config,datasets,batching,comments,notifications,projects,settings,users,context,http}.ts`, `scripts/` (seed, démo, admin initial), `test/`.
- `packages/shared/src/` : `env.ts`, `permissions.ts`, `roles.ts`, `workflow.ts`, `schemas.ts`, `ingestion.ts`, `analytics.ts`, `integrations.ts`, `password.ts`.
- Routes `apps/web/app/api/(core)/`.

## Règles du domaine
- Migrations réversibles `NNNN_nom.up.sql` / `.down.sql`, numéro suivant le plus haut existant (≥ 0070, ADR-0016). Jamais modifier une migration publiée. Tester up → down → up.
- `submissions` est partitionnée : toute requête doit permettre l'élagage des partitions (filtre sur les colonnes de partition quand c'est possible) ; vérifier avec `EXPLAIN`.
- Lignes utilisables : `superseded_by IS NULL AND kobo_deleted_at IS NULL` (ADR-0010). Toute vue ou fonction redéfinie doit conserver ce filtre (piège : recopier 0045/0046 sans lui).
- `packages/shared` reste sans dépendance base ou réseau : types, zod, constantes, fonctions pures.
- Toute écriture sensible : `recordAudit` dans la même transaction ; chaque transition de lot écrit `dataset.transition` (l'onglet Historique en dépend).
- Permissions vérifiées côté serveur avec `can()` ; ajouter une action = mettre à jour `permissions.ts`, ses tests et `docs/api/users.md`.
- Le regroupement automatique en lots (`batching.ts`) ne touche jamais un lot déjà en revue, validé, publié ou rejeté (lot de suite `-2`, ADR-0012).

## Docs à tenir à jour
`docs/api/workflow.md`, `docs/api/core-settings.md`, `docs/api/users.md`, `docs/architecture.md` (modèle de données), ADR si la décision est structurante.
