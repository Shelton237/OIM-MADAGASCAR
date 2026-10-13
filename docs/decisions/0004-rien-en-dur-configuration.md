# ADR-0004 — Rien de codé en dur : la configuration pilote le métier

- Statut : accepté
- Date : 2026-10-07

## Contexte
Les formulaires KoBo de l'OIM évoluent (versions, nouveaux rounds) et d'autres pays pourront suivre (R-KB-8, R-NF-1).

## Décision
Questionnaires, correspondance des champs (`forms.normalisation`), indicateurs, seuils, tableaux de bord, mises en page de rapports, règles de regroupement en lots, URL KoBo et identifiants sont des **données** (base ou variables d'environnement), éditables par la console ou des scripts, jamais des constantes dans le code. La dimension pays existe partout dès la phase 1.

## Conséquences
- Le jeu de démonstration est lui-même de la configuration (`packages/db/scripts/demo/`).
- Brancher les vrais formulaires de l'OIM = saisir la correspondance et recréer les indicateurs, sans développement (`docs/runbooks/kobo-jour-j.md`).
