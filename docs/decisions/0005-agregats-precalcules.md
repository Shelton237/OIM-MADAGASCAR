# ADR-0005 — Les écrans lisent des agrégats pré-calculés

- Statut : accepté
- Date : 2026-10-07

## Contexte
R-NF-7 et l'objectif de performance (50 utilisateurs simultanés, affichage en moins de 3 s) avec des centaines de milliers de soumissions.

## Décision
Le worker `analytics` calcule des agrégats par indicateur, jour et unité ; le recalcul est **incrémental** (jours « sales » signalés par `analytics_dirty_days`). Les routes `(analytics)` ne lisent que ces agrégats ; la seule exception est le détail d'enregistrements, paginé et soumis aux permissions.

## Conséquences
- Les chiffres ont une fraîcheur (`asOf`) affichée à l'écran.
- Tout changement des lignes source (révision, suppression KoBo) doit marquer les jours concernés comme sales (fait par la migration 0070, ADR-0010).
