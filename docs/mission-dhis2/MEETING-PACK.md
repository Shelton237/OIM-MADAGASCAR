# Pack technique pour les premières séances OIM / DHIS2

**À compléter avant réunion** par les agents business-analyst, dhis2-specialist, dtm-data-governance et solution-architect. Ce document n'est pas un compte rendu de réunion déjà tenue.

## Démonstration proposée (données synthétiques uniquement)

1. Ingestion KoBo fictive dans MDP et visualisation du lot.
2. Contrôle qualité, validation et production d'agrégats.
3. Configuration d'une cible DHIS2 de laboratoire, mapping indicateurs / unités.
4. Prévalidation puis `dry_run` téléchargeable en JSON `dataValues`.
5. Transmission au **laboratoire seulement**, lecture du résumé d'import, journal et trace.
6. Rejeu idempotent, rejet de mapping, erreur de réseau, correction puis nouvelle tentative.

## Questions prioritaires pour l'OIM et le ministère

1. Valider la finalité sanitaire et les flux précis, et si les agrégats suffisent.
2. Partager les versions, documentation API et accès d'une instance DHIS2 de test, jamais les secrets en séance ouverte.
3. Fournir la liste approuvée des dataElements, unités d'organisation, catégories, jeux de données, fréquences et définitions métier.
4. Confirmer règles de validation, de correction, de rétractation, de masquage des petits effectifs et de conservation.
5. Désigner un point focal technique DHIS2 et un responsable acceptant les résultats de recette.
6. Fixer les exigences de pilote, les preuves et documents attendus, la formation et les responsabilités de support.
7. Définir la remise des sources, la licence des composants CBC préexistants et la sécurité des accès.
8. Confirmer le calendrier réel figurant dans le contrat et les annexes.

## Supports à produire avant le rendez-vous

- Diagramme HLD v1 + data flow et inventaire des API actuelles.
- Dictionnaire de données « existant / hypothétique / attendu du ministère ».
- Captures d'écran de la console, maquette UX et résultats des tests synthétiques.
- Matrice d'exigences avec preuves de code, tests mock, tests labo et inconnues.
- Liste priorisée des décisions en attente (`DECISIONS.md`).

## Critère de réussite

À la fin de la réunion, chaque décision bloquante possède un responsable, un délai et une référence écrite; aucun engagement technique nouveau n'est considéré accepté sur la seule base d'une hypothèse.

## Constats du laboratoire DHIS2 2.41.1 (14 nov. 2026, PR #58, run 43566989537)

À présenter à l'équipe DHIS2 du ministère :

1. Après tout import de métadonnées, DHIS2 refuse les valeurs (`E7644`) tant que son cache n'est pas vidé : à intégrer dans leur procédure de création des éléments destinés à MDP.
2. Import des métadonnées par type et dans l'ordre (unités, éléments, rôles/utilisateurs/groupes, jeux de données).
3. Compte de service : droits minimaux `F_DATAVALUE_ADD` (+ `F_DATAVALUE_DELETE` seulement si la rétractation est décidée, EXT-08), partage du jeu de données en écriture de données, unités assignées.
4. Une période close est bien refusée côté DHIS2, et un élément inconnu rejeté : MDP le signale comme échec, sans inscrire de valeur transmise.
