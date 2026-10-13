# ADR-0001 — Monorepo TypeScript (pnpm + Turborepo)

- Statut : accepté
- Date : 2026-10-07 (consigné le 2026-10-13)

## Contexte
Une plateforme web, un traitement de fond (ingestion, agrégats, rapports) et une base partagée, développés et maintenus par une très petite équipe puis par un agent de développement (ADR-0013). Le SRS impose des licences permissives et la maintenabilité.

## Décision
Un seul langage, **TypeScript**, dans un monorepo **pnpm** + **Turborepo** : `apps/web` (Next.js App Router, écrans + API), `apps/worker` (Node, domaines `core`, `ingestion`, `analytics`, `integrations`), `packages/db` (Drizzle + SQL), `packages/shared` (zod, permissions, constantes). Les routes du web appellent les mêmes services que le worker.

## Conséquences
- Types et schémas partagés de bout en bout ; un changement de contrat casse la compilation au lieu de casser la production.
- Une seule CI, une seule chaîne d'outils. Contrepartie : discipline de frontières entre paquets (voir `docs/architecture.md` §2) et `packages/shared` sans dépendance.
