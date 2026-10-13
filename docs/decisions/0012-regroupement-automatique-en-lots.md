# ADR-0012 — Regroupement automatique des soumissions en lots

- Statut : accepté
- Date : 2026-10-13 (migration 0072)

## Contexte
Le workflow de validation travaille sur des lots. Sans règle, les soumissions réelles restaient « ingérées », invisibles pour la plupart des rôles et non exportables.

## Décision
Règle par projet (`dataset_batching_rules`) : période jour / semaine ISO / mois, découpage aucun / formulaire / site, fuseau (défaut `Indian/Antananarivo`), état initial (défaut provisoire), modèle de code neutre en langue. Défaut : hebdomadaire, par formulaire, automatique. Tâche `core.datasets.batch` toutes les 15 min et bouton « Regrouper maintenant ». Un lot en revue, validé, publié ou rejeté ne reçoit jamais rien : les arrivées tardives vont dans un **lot de suite** (`-2`, `-3`…), signalé dans l'historique du lot fermé.

## Conséquences
- Les lots créés à la main ou par la démo ne sont jamais modifiés par la règle.
- La règle définitive (période, découpage) est à confirmer avec l'OIM.
