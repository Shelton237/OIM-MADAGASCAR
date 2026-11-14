---
name: publier-une-version
description: Figer une version de MDP (SemVer) — CHANGELOG daté, numéro dans tous les package.json, recette de bout en bout archivée, documents de version courante, pull request de publication, balise posée par l'exploitant. À utiliser quand le responsable du projet demande de figer une version.
---

# Publier une version

Référence complète : `docs/runbooks/publier-une-version.md`. Ne jamais inventer un numéro au fil de l'eau : tout s'accumule dans « Non publié » jusqu'à cette procédure, déclenchée sur demande.

1. **Choisir le numéro** (ADR-0014) : correctifs seuls → patch ; fonctions ou migrations compatibles → mineure ; contrat cassé → majeure.
2. **Recette** : exécution verte de la CI de `main` au commit visé. Télécharger l'artefact `playwright-report`, puis `node scripts/e2e-summary.mjs --input …/results.json --version X.Y.Z --date AAAA-MM-JJ --commit <sha> --run-url <url>` → `docs/qa/recettes/X.Y.Z-AAAA-MM-JJ.md`. Si l'artefact est inaccessible, écrire le verdict tiré de l'API (job et étapes) et noter qui régénère le tableau, et avant quand (rétention de l'artefact).
3. **Branche** `release/vX.Y.Z` depuis `main` :
   - `CHANGELOG.md` : `## [Non publié]` vide, puis `## [X.Y.Z] - AAAA-MM-JJ` avec le contenu accumulé ;
   - `"version"` identique dans tous les `package.json` (racine, `apps/*`, `apps/worker/*`, `packages/*`) ;
   - version courante dans `CLAUDE.md` (en-tête), `README.md`, `docs/qa/matrice-srs.md`.
4. **PR « Version X.Y.Z »** : contenu de la version, limites de la recette, actions de l'exploitant ; CI verte ; fusion sur accord.
5. **Après fusion** : l'exploitant pose la balise `vX.Y.Z` sur le commit de fusion et crée la *release* GitHub avec la section du CHANGELOG ; noter la demande dans ClickUp.
