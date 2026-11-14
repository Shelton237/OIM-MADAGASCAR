---
name: prise-en-main
description: Reprendre MDP quand on ne le connaît pas (nouvelle équipe, nouveau prestataire, nouvelle session) — ordre de lecture, installation du poste, carte du code, où regarder pour chaque type de question. À utiliser au tout début d'une reprise.
---

# Prise en main de MDP

1. **Lire dans cet ordre** : `CLAUDE.md` (règles), `docs/transfert/README.md` (guide de reprise), `CONTRIBUTING.md`, `docs/architecture.md`, puis `CHANGELOG.md` (dernière version et « Non publié »).
2. **Installer le poste** : `docs/transfert/README.md` §2 (`pnpm dev:db`, migrations, jeux de développement et de démonstration, `pnpm dev`, `pnpm test`).
3. **Situer une question** :
   - « Comment ça marche ? » → `docs/architecture.md`, puis `docs/api/<domaine>.md`.
   - « Pourquoi c'est fait ainsi ? » → `docs/decisions/` (ADR).
   - « Qu'est-ce qui est livré, qu'est-ce qui manque ? » → `docs/qa/matrice-srs.md`.
   - « Comment exploiter ? » → `docs/runbooks/`, `docs/ops/`.
   - « Qui décide ? » → `CLAUDE.md` §8.
   - « Qu'est-ce qui est en cours ? » → pull requests ouvertes, ClickUp, section « Non publié » du CHANGELOG.
4. **Modifier** : skill `methode-6-etapes` ; recettes concrètes : `docs/transfert/recettes-de-modification.md` ; base de données : skill `nouvelle-migration`.
5. **Mesurer la reprise** : `docs/transfert/reprise-a-froid.md`.
