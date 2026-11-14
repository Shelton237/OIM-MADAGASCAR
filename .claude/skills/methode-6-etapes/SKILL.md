---
name: methode-6-etapes
description: Méthode de travail de MDP pour toute modification du code (correctif, évolution, constat d'audit) — comprendre, concevoir, tester d'abord, développer, vérifier, livrer et tracer. À suivre avant d'écrire la première ligne de code.
---

# Méthode en 6 étapes

Valable pour une équipe humaine comme pour un assistant. Règle d'or : on ne passe pas à l'étape suivante tant que ce qu'elle doit produire n'existe pas.

## 1. Comprendre
- Lire `CLAUDE.md`, la fiche du domaine (`.claude/agents/<domaine>.md`) et les docs citées.
- Reproduire le défaut dans le code (fichier et ligne) ou préciser le besoin ; le relier à l'exigence du cahier des charges (`R-…`, `docs/qa/matrice-srs.md`).
- Mesurer l'impact sur les données (personnelles, validées, partagées) et sur l'exploitation.
- **Sortie** : critères d'acceptation écrits (dans la PR ou le ticket ClickUp).

## 2. Concevoir
- La solution la plus simple qui respecte les règles de `CLAUDE.md` §4 et §5 (rien en dur, migrations additives, licences, FR/EN, jetons de design).
- Effets ailleurs : base, déploiement (variables), autre domaine, décisions de l'OIM. Une décision qui engage la suite = un ADR (`docs/decisions/`).
- Ce qui relève du responsable du projet ou de l'OIM (`CLAUDE.md` §8) : poser la question, ne pas trancher.
- **Sortie** : plan court et risques identifiés.

## 3. Tester d'abord
- Écrire le test qui échoue sans la modification : unitaire, intégration sur PostGIS (`DATABASE_URL_TEST`), ou bout en bout (`apps/web/e2e/`).
- **Sortie** : le test.

## 4. Développer
- Branche `feature/<sujet>` ou `fix/<sujet>` depuis `main` à jour ; petits changements ; commits en anglais à l'impératif.
- Dans la même PR : tests, docs (`docs/api/`, runbooks), entrée `CHANGELOG.md` (« Non publié », rubrique « Exploitation » si l'exploitant doit agir).
- **Sortie** : le code, et le test qui passe.

## 5. Vérifier
- En local si possible : `pnpm lint && pnpm turbo run typecheck && pnpm test && pnpm build` ; sinon le dire, **seule la CI fait foi**.
- PR avec le gabarit, CI verte (échecs : `gh api repos/<dépôt>/check-runs/<job_id>/annotations`), relecture (agent `reviewer-qa`, puis l'exploitant).
- **Sortie** : PR verte et relue.

## 6. Livrer et tracer
- Fusion **uniquement sur accord explicite** du responsable du projet : `main` part en production.
- Suivre le déploiement jusqu'au bout ; ce qui reste à faire ou à décider va dans ClickUp, jamais seulement dans la conversation.
- Figer une version quand c'est demandé : skill `publier-une-version`.
- **Sortie** : version en ligne, documentée, traçable.
