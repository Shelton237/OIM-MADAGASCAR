# ADR-0011 — Exclusion des données personnelles avant stockage

- Statut : accepté
- Date : 2026-10-13

## Contexte
Les formulaires peuvent contenir noms, téléphones, numéros de pièce. R-NF-15 et la loi malgache 2014-038 imposent la minimisation ; l'OIM a sa propre politique de protection des données.

## Décision
Chaque formulaire porte `normalisation.excludeFields` (chemins de questions, y compris dans les groupes et répétitions), édité dans la console. Ces champs sont **retirés avant stockage**, pour le webhook comme pour le rattrapage ; un retraitement retire aussi les champs nouvellement exclus des charges déjà stockées.

## Conséquences
- La liste des champs à exclure doit être validée par le point focal protection des données de l'OIM avant le branchement réel.
- Résiduel connu : la charge d'un webhook transite non filtrée dans la file pg-boss jusqu'à son traitement (rétention de la file à régler).
