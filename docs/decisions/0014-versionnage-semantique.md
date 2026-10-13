# ADR-0014 — Versionnage sémantique, CHANGELOG et balises

- Statut : accepté
- Date : 2026-10-13

## Contexte
Les paquets étaient tous en `0.1.0`, sans balise ni journal des changements. Pour une maintenance sans mémoire entre deux sessions, le « quoi » et le « pourquoi » de chaque version doivent être écrits.

## Décision
- **SemVer** `MAJEUR.MINEUR.CORRECTIF` pour le produit entier (tous les `package.json` portent la même version).
  - CORRECTIF : correction sans changement de contrat ni de migration.
  - MINEUR : nouvelle fonctionnalité, nouvelle migration compatible, nouveau réglage.
  - MAJEUR : contrat d'API cassant, migration non réversible, changement de stack.
- `CHANGELOG.md` au format *Keep a Changelog*, en français, section « Non publié » alimentée par chaque PR.
- Balise Git annotée `vX.Y.Z` sur `main` à chaque publication (`docs/runbooks/publier-une-version.md`) ; le déploiement se fait à partir d'une balise.
- Historique reconstitué : 1.0.0 (démo du 9 oct.), 1.1.0 (corrections de l'audit, PR #1), 1.2.0 (préparation KoBo et base documentaire, PR #2 et #3).

## Conséquences
- La version est visible dans le CHANGELOG et dans les balises ; elle pourra être affichée dans l'interface (clé `shell.footer` déjà prévue).
