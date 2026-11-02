# ADR-0029 — MDP source de vérité des données validées, Power BI couche de partage

- Statut : accepté (Fabrice, 2 novembre 2026)
- Date : 2026-11-02

## Contexte

La note d'architecture de l'OIM prévoit des tableaux de bord **Power BI** partagés avec le ministère de la Santé, l'OMS et les clusters, alimentés par les données du DTM, ainsi qu'un échange avec **DHIS2** (R-IO-1 à R-IO-5, R-DH-1 à R-DH-4). Deux positionnements étaient possibles :

1. Power BI lit directement la base (ou des extractions manuelles) et devient de fait un second référentiel, avec ses propres règles de calcul, sans distinction entre données provisoires et validées, et avec un risque de fuite de lignes individuelles (R-NF-13, R-NF-15).
2. La plateforme reste l'unique source de vérité : elle calcule, valide, gèle et trace (ADR-0005, ADR-0019, ADR-0025) ; Power BI n'est qu'une **couche de partage** alimentée par un flux que la plateforme publie, limité aux agrégats validés.

Contraintes : rien de codé en dur (ADR-0004), licences permissives (ADR-0003), aucune donnée personnelle hors de la plateforme (R-NF-15), séparation des tâches du workflow (R-VW-4 : seuls validé et publié sont exportables par défaut), rafraîchissement planifié de Power BI Service (jusqu'à huit fois par jour) sans intervention manuelle.

## Décision

1. **MDP est la source de vérité des données validées.** Tout chiffre partagé à l'extérieur provient des agrégats pré-calculés de la plateforme, pour des lots aux états **validé** ou **publié**, avec les **petits effectifs masqués** selon le seuil du projet (`analytics.minCellSize`) et la suppression secondaire des rapports. Aucune soumission, aucun champ personnel, aucune donnée provisoire ne sort par ce canal.
2. **Power BI (et Excel) est une couche de partage libre**, alimentée par le **flux de données validées** : `GET /api/integrations/feed/{projet}`, OData v4 minimal en lecture seule (`$metadata`, collections `Indicators`, `Periods`, `Units`, `Sites`, `Aggregates`, `Flows`, `Batches`, `$filter`, `$orderby`, `$top`, `$skip`, `$count`, `$select`) et CSV équivalent (`?format=csv`). Sérialisation écrite dans le dépôt, sans bibliothèque supplémentaire, contrat testé.
3. **Un jeton par partenaire** (`feed_tokens`) : libellé, portée (collections, niveaux), expiration, révocation, limite de débit, journal des accès, audit `feed.token.*` et `feed.read` agrégé par jour. Le jeton est affiché une seule fois et stocké haché. L'en-tête `Authorization: Bearer` est la voie normale ; la clé en paramètre d'adresse n'est acceptée que si le jeton l'autorise (Power BI Service).
4. **Traçabilité** : chaque ligne d'agrégat porte les lots dont la période la recouvre et l'empreinte de leurs compositions gelées (`BatchCodes`, `BatchDigest`), comme les rapports et les exports (ADR-0019). Les en-têtes `Last-Modified` et `ETag` viennent de la fraîcheur des données, jamais de l'horloge.
5. **DHIS2** reste le canal d'intégration institutionnelle (connecteur existant) ; sa préparation passe par l'**essai à blanc téléchargeable** (`dataValueSets` JSON) validé avec le ministère avant toute instance.
6. Les modèles Power BI livrés par le dépôt (`docs/powerbi/`) sont des **descriptions** (modèle sémantique en JSON, requêtes M, mesures DAX) : aucun fichier binaire `.pbix`/`.pbit` n'est versionné.

## Conséquences

- Les partenaires ne reçoivent jamais d'accès à la base ni aux écrans internes ; un retrait d'accès est une révocation de jeton, immédiate.
- Les calculs (ratios, parts, masquage) sont faits par la plateforme ; un tableau de bord Power BI ne doit pas recalculer un indicateur à partir de données plus fines qu'il ne reçoit. Une différence entre un chiffre Power BI et un chiffre de la plateforme se résout toujours en faveur de la plateforme.
- Les licences Power BI Pro nécessaires au partage dans Power BI Service sont à la charge des organisations qui publient ; la plateforme n'en dépend pas (le CSV et Excel restent disponibles).
- Un filtre OData hors du sous-ensemble (`or`, fonctions) est refusé explicitement : Power BI replie alors le filtrage côté client, ce qui reste correct sur des volumes de quelques milliers de lignes par collection.
- Reste à faire : décision de l'OIM sur la liste des partenaires et la portée de chaque jeton (§8 de `CLAUDE.md`) ; configuration `settings.feed.flows` par projet quand des indicateurs d'origine et de destination sont définis ; identifiants DHIS2 du ministère (`docs/runbooks/dhis2.md`).
