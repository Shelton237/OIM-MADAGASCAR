# ADR-0013 — Modèle de maintenance : agent de développement + revue humaine

- Statut : accepté (décision de Fabrice, 13 oct. 2026)
- Date : 2026-10-13

## Contexte
Le projet doit être maintenu sur plusieurs années. Fabrice a décidé que le développement, la correction des bugs et les améliorations sont faits par un agent de développement (Claude), et que Saturin fait la revue de code et l'exploitation. Jusqu'ici, les règles du sprint 2 interdisaient les fichiers de consignes destinés aux outils d'IA (`docs/SPRINT2.md`, `.gitignore` sur `AGENTS.md`).

## Décision
- Le dépôt porte sa propre mémoire : `CLAUDE.md` (consignes racine), `.claude/agents/` (sept agents à périmètres disjoints : data-core, ingestion, analytics, workflow-reports, design-system, frontend, reviewer-qa), `docs/architecture.md`, `docs/design-system.md`, `docs/decisions/`, `docs/runbooks/`, `docs/roadmap.md`, `CHANGELOG.md`.
- Ces fichiers sont l'**exception** à la règle « aucune mention d'un outil d'IA » ; le code et ses commentaires restent neutres.
- Chaque tâche = une PR avec code, tests, docs et CHANGELOG ; Saturin relit ; Fabrice décide de la fusion, qui vaut mise en production (ADR-0017).
- L'agent ne tourne pas en continu : il travaille dans des sessions ouvertes par Fabrice. Les bugs et demandes arrivent par ClickUp et la supervision (ADR-0015).

## Conséquences
- `docs/TEAM.md` et `docs/SPRINT2.md` deviennent des annexes historiques ; la répartition des agents de `TEAM.md` est remplacée par celle de `CLAUDE.md`.
- Toute connaissance utile découverte pendant une session est écrite dans le dépôt, pas seulement dans la conversation.
