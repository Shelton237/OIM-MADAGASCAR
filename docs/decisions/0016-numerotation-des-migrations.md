# ADR-0016 — Numérotation des migrations

- Statut : accepté
- Date : 2026-10-13

## Contexte
Le sprint 2 attribuait des plages par équipe (0001–0019 core, 0020–0039 ingestion, 0040–0059 analytics, 0060–0079 integrations). Les nouveaux travaux en parallèle ont utilisé 0070, 0072 ; le runner applique les fichiers non encore appliqués dans l'ordre numérique.

## Décision
- Les plages historiques restent ; **toute nouvelle migration prend le numéro libre suivant le plus haut existant** (après 0072 : 0073, 0074…), quel que soit le domaine.
- En travail parallèle, réserver les numéros à l'avance dans la consigne de chaque agent.
- Jamais de renumérotation ; jamais de modification d'une migration appliquée en production ; toujours un `.down.sql` testé.
- Une vue ou fonction redéfinie part de **sa dernière définition** (pas de la migration d'origine), pour ne pas perdre un filtre (cas de `analytics_observations` redéfinie en 0070).
