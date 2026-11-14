# Contrat d'échange MDP → DHIS2 (MDH-02)

**Auteur :** agent `dhis2-specialist` · **Date :** 14 novembre 2026 · **Statut : proposition**, à relire par `solution-architect` et `workflow-reports`, puis à confronter au laboratoire (MDH-03) et aux réponses du ministère (EXT-xx). Aucun UID national, aucune décision OIM/ministère n'est supposé ici. Les écarts du code actuel sont référencés `AUD-xx` (`audit-connecteur.md`).

Légende : **[code]** = comportement actuel vérifié dans le code ; **[proposé]** = à implémenter ; **[à confirmer]** = dépend d'une décision externe ou d'une observation en laboratoire.

## 1. Périmètre et sens du flux

- Sens unique **MDP → DHIS2**, données **agrégées** uniquement, aucun enregistrement individuel [code] ; tout autre sens ou granularité relève de EXT-02 / EXT-03 [à confirmer].
- Seuls partent les agrégats des lots aux états exportables (validé, publié par défaut) et au-dessus du seuil de petits effectifs [code].
- Point d'entrée DHIS2 unique : `POST {baseUrl}/api/dataValueSets` (import), `GET {baseUrl}/api/system/info` (test) [code] ; appels de lecture de métadonnées pour le préflight en ligne [proposé, `preflight.md`].

## 2. Versions supportées

| Version DHIS2 | Statut proposé | Ce qui varie pour MDP |
|---|---|---|
| < 2.38 (ou appel `/api/37/…`) | Lecture compatible, **non visée**, non testée | Résumé d'import « plat » à la racine ; erreurs en HTTP 200. Jetons d'accès désactivés par défaut avant 2.38 (`dhis.conf`). |
| 2.38 | Lecture compatible, non visée | Enveloppe : l'ancien objet racine devient `response` ; erreur d'import synchrone → **HTTP 409** (source : notes 2.38). |
| 2.39 | **Visée** | Même forme que 2.38. Correctif du réglage « exiger que les éléments appartiennent au jeu de données » à partir de 2.39.2 (avant : imports refusés à tort) — vérifier le correctif de l'instance. |
| 2.40 | **Visée** | Les UID mal formés sont refusés (« Invalid UID for property … ») ; une valeur supprimée l'est logiquement (`deleted: true`). Valeur identique à l'existante : ignorée. |
| 2.41 | **Visée** | Notes de version : propriétés de partage historiques retirées → lire l'objet `sharing` / le champ `access`, jamais `publicAccess`/`userGroupAccesses` de premier niveau (impact préflight). Aucun changement documenté sur `dataValueSets` dans les notes consultées. |
| ≥ 2.42 | Inconnu | À évaluer si l'instance nationale y est (EXT-05). |

La version réelle de l'instance de test et de l'instance nationale est **à confirmer (EXT-05, EXT-01)**. Le connecteur lit les deux formes de résumé sans réglage [code] ; il ne conserve pas la version lue [écart AUD-11, proposé : la stocker sur la cible à chaque test et la reporter dans chaque résumé de tâche].

## 3. Requête d'import

### 3.1 Appel

```
POST {baseUrl}/api/dataValueSets?importStrategy=CREATE_AND_UPDATE&dryRun=false&async=false[&dataSet={uid}]
Content-Type: application/json
Accept: application/json
Authorization: ApiToken {jeton}   |   Basic base64(utilisateur:mot de passe)
```

| Paramètre | Valeur MDP | Statut | Remarque |
|---|---|---|---|
| `importStrategy` | `CREATE_AND_UPDATE` | [code] défaut ; `CREATE`, `UPDATE` aussi acceptés | Proposé : seule valeur autorisée pour l'import (AUD-10). `DELETE` réservé à la rétractation. |
| `dryRun` | `false` | [code] | `true` pour l'essai à blanc **distant** [proposé AUD-07]. |
| `async` | `false` | [code] | Nécessaire pour lire le résumé dans la réponse ; les règles 409 des notes 2.38 ne visent que les appels synchrones. |
| `dataSet` | uid de la cible si configuré | [code] en paramètre de requête | La documentation 2.40 décrit ce paramètre pour le CSV ; en JSON, le jeu de données se porte dans le corps. [proposé AUD-08] : le placer aussi dans le corps ; effet exact **à vérifier en laboratoire**. |
| `idScheme` (et `dataElementIdScheme`, `orgUnitIdScheme`, `categoryOptionComboIdScheme`, `attributeOptionComboIdScheme`) | absent → `uid` (défaut documenté hors ADX) | [code] implicite | [proposé] fixer `idScheme=UID` explicitement. Aucune correspondance par nom ou par code. |
| `preheatCache`, `skipExistingCheck`, `skipAudit`, `force` | absents | [code] | `force` (contournement des verrous, superutilisateur) et `skipAudit` sont **interdits** par ce contrat. |

### 3.2 Corps

```json
{
  "dataValues": [
    { "dataElement": "<uid>", "orgUnit": "<uid>", "period": "<id période>", "value": "<texte>",
      "categoryOptionCombo": "<uid, optionnel>", "attributeOptionCombo": "<uid, optionnel>" }
  ]
}
```

- Une valeur par point `(dataElement, orgUnit, period, categoryOptionCombo, attributeOptionCombo)` ; jamais deux fois le même point dans une charge (exclusion `target_conflict`) [code].
- `categoryOptionCombo` / `attributeOptionCombo` absents : DHIS2 applique le combo par défaut **si** le catCombo de l'élément (resp. l'attribut du dataSet) est le combo par défaut ; sinon la valeur est rejetée ou mal ventilée — contrôle P-ON-04/05 [à confirmer en laboratoire].
- `value` : texte, décimales avec point, jamais de notation exponentielle [proposé AUD-16] ; entiers pour les comptes (`transform.integer`).
- Champs non utilisés par MDP : `comment`, `completeDate`, `followup`, `storedBy`. L'enregistrement de complétude du jeu de données n'est **pas** dans le périmètre [à confirmer EXT-09].
- Identifiants : UID DHIS2 de 11 caractères, `^[A-Za-z][A-Za-z0-9]{10}$` [proposé AUD-05 : refus à la saisie].

### 3.3 Périodes

| `periodType` cible | Identifiant | Exemple | Statut |
|---|---|---|---|
| `daily` | `yyyyMMdd` | `20261102` | [code] |
| `weekly` (ISO, lundi) | `yyyyWn` (sans zéro) | `2026W44`, `2026W2` | [code] |
| `monthly` | `yyyyMM` | `202611` | [code] |
| `quarterly` | `yyyyQn` | `2026Q4` | [code] |
| `yearly` | `yyyy` | `2026` | [code] |
| `WeeklyWednesday`, `BiWeekly`, `SixMonthly`, années financières | — | — | non pris en charge [à confirmer EXT-07] |

Règle contractuelle [proposé AUD-02] : la période demandée `[start, end]` doit être **exactement** une période du `periodType` de la cible ; sinon refus 422 avant toute construction. Le `periodType` de la planification doit égaler celui de la cible. Calendrier de l'instance supposé ISO 8601 : à vérifier via `/api/system/info` [à confirmer EXT-05].

## 4. Rétractation

```
POST {baseUrl}/api/dataValueSets?importStrategy=DELETE&dryRun=false&async=false[&dataSet={uid}]
{ "dataValues": [ { "dataElement", "orgUnit", "period", "value": "", "categoryOptionCombo?", "attributeOptionCombo?" } ] }
```

- [code] Envoyée après les valeurs, lors d'un export **complet** d'une période, pour les clés du registre que MDP ne produit plus, si l'élément est encore en correspondance ; `retractRemoved` vaut aujourd'hui `true` par défaut.
- **Règle du programme** : `retractRemoved = false` par défaut sur toute cible de test ou nationale tant que **EXT-08** n'est pas décidé ; aucune rétractation automatique vers une instance nationale sans décision documentée (auteur, date, référence) [proposé AUD-01].
- DHIS2 2.40 : suppression logique (`deleted: true`), lisible avec `includeDeleted=true` ; une nouvelle valeur sur la même clé la réactive [à confirmer en laboratoire pour 2.39 et 2.41].
- Droits requis pour supprimer (autorité, partage) : **à confirmer en laboratoire** ; ne pas les déduire des droits d'import.

## 5. Réponses attendues

### 5.1 Formes

**2.38 et suivantes (synchrone)** — enveloppe, `response` = résumé d'import :

```json
{
  "httpStatus": "OK", "httpStatusCode": 200, "status": "OK", "message": "Import was successful.",
  "response": {
    "responseType": "ImportSummary", "status": "SUCCESS",
    "importCount": { "imported": 2, "updated": 1, "ignored": 0, "deleted": 0 },
    "conflicts": []
  }
}
```

**Avant 2.38 (ou `/api/37/`)** — le résumé est à la racine : `{ "responseType": "ImportSummary", "status": "SUCCESS", "importCount": {...}, "conflicts": [...] }`.

Les exemples ci-dessus illustrent les champs lus par MDP ; les libellés `message` et la forme exacte d'un conflit (`object`, `value`, et selon la version `errorCode`, `property`, `indexes`, `objects`) **sont à relever sur le laboratoire pour 2.39, 2.40 et 2.41** avant d'être figés dans les tests.

### 5.2 Règle de succès [code, DH-01]

Succès **si et seulement si** : statut `SUCCESS` (résumé) ou `OK` (enveloppe sans statut interne), **aucun conflit**, et `imported + updated + ignored + deleted = nombre de valeurs envoyées`. Proposé (AUD-09) : `ignored` > 0 sur des clés jamais transmises auparavant → tâche « Partiel », motif « valeurs ignorées sans conflit ».

## 6. Codes et traitement

| Réponse | État de la tâche MDP | Nouvel essai auto | Registre | Message utilisateur (FR) | Statut |
|---|---|---|---|---|---|
| 200, `SUCCESS`, comptes complets, 0 conflit | `succeeded` | — | mis à jour | « Transmission confirmée par DHIS2. » | [code] |
| 200 ou 409, `WARNING`, conflits, `imported+updated > 0` | `partial` | non | inchangé | « DHIS2 a accepté une partie des valeurs ; voir les conflits. » | [code] |
| 409, `ERROR` ou conflits sans valeur importée | `failed` | non | inchangé | « DHIS2 a refusé l'import ; voir les conflits. » | [code] |
| 200, statut absent/inconnu ou comptes incomplets | `failed`/`partial` | non | inchangé | « Import non confirmé par DHIS2. » | [code] |
| 400, 404, 413, 415, autre 4xx | `failed` | non | inchangé | « Requête refusée par DHIS2 (HTTP n). Vérifier l'URL et la configuration. » | [code] |
| 401, 403 | `failed` | non | inchangé | « Identifiants refusés par DHIS2. » | [code] |
| 3xx | `failed` | non | inchangé | « DHIS2 a répondu par une redirection : configurer l'URL finale » (proposé : distinguer la page de connexion, AUD-14) | [code] |
| 429, 5xx | `retry_wait` puis `failed` après 5 tentatives | oui (30 s, 2 min, 10 min, 30 min, 1 h) | inchangé | « DHIS2 momentanément indisponible ; nouvel essai programmé. » | [code] |
| Erreur réseau, délai dépassé | idem | oui | inchangé | Proposé : « Délai dépassé : résultat inconnu côté DHIS2 ; le nouvel essai est sans doublon (CREATE_AND_UPDATE). » | [code] / [proposé] |
| Adresse refusée (privée, http) | `failed` | non | inchangé | « Adresse cible refusée par la politique de sortie. » | [code] |
| Rétractation en échec après envoi réussi | `partial` | non | valeurs envoyées inscrites, clés à retirer conservées | « Valeurs transmises ; suppression de n valeurs obsolètes en échec. » | [code] |

Classement des conflits [proposé, à alimenter par le laboratoire] : UID inconnu ou mal formé ; unité non affectée au jeu de données ou hors du périmètre de saisie du compte ; période verrouillée (expiration, période de saisie, approbation) ; combinaison d'options hors catCombo ; option de catégorie hors dates ou hors unité ; valeur incompatible avec le type. Chaque classe reçoit un message FR/EN et une action (corriger la correspondance, demander l'ouverture de la période, demander le partage).

## 7. Cas de rejet

### 7.1 Avant envoi, par MDP

| Cas | Comportement | Statut |
|---|---|---|
| État de données non exportable demandé | 422 `state_not_exportable` | [code] |
| Envoi réel sur une cible sans `liveEnabled` | 409 `live_disabled` / tâche `refused` | [code] |
| Cible désactivée | 409 `target_disabled` / `refused` | [code] |
| Deux indicateurs vers le même élément + options ; deux unités vers la même unité | 422 `duplicate_mapping` | [code] |
| Deux valeurs sur le même point à la construction | exclues `target_conflict` | [code] |
| Unité sans UID DHIS2 | exclue `unit_not_mapped` (jamais devinée) | [code] |
| Petit effectif ou cellule secondaire | exclue `suppressed` | [code] |
| Période non alignée sur le `periodType` | **à ajouter** : 422 | [proposé AUD-02] |
| UID mal formé | **à ajouter** : 422 à la saisie | [proposé AUD-05] |
| Clé d'option autre que COC/AOC | **à ajouter** : 422 | [proposé AUD-06] |
| `retractRemoved: true` sans référence de décision EXT-08 | **à ajouter** : 422 | [proposé AUD-01] |
| Changement d'origine sans réinitialisation du registre | **à ajouter** : registre lié à l'origine | [proposé AUD-03] |

### 7.2 Par DHIS2 (à observer en laboratoire)

UID inexistant ou invalide (2.40+ : refus explicite) ; unité non affectée au dataSet ou hors hiérarchie de saisie de l'utilisateur ; période expirée (`expiryDays`), hors période de saisie (`dataInputPeriods`), future au-delà de `openFuturePeriods`, ou approuvée ; COC hors catCombo ; option d'attribut hors dates/unités ; valeur hors type ; absence de partage « données : écriture » sur le dataSet ; jeton restreint par IP ou méthode.

## 8. Ce qui reste à confirmer

| Sujet | Renvoi |
|---|---|
| Systèmes, versions exactes des instances de test et nationale | EXT-01, EXT-05 |
| Sens du flux (retour DHIS2 → MDP ?) | EXT-02 |
| Agrégats seulement | EXT-03 (aucun flux individuel par défaut) |
| Liste des indicateurs, ventilations, combos de catégories | EXT-04, EXT-06 |
| UID dataElements, COC, AOC, orgUnits, dataSets | EXT-06 |
| Types de période, calendrier, niveaux d'unités | EXT-07 |
| Politique de correction et de suppression (rétractation) | **EXT-08** |
| Approbation, complétude du jeu de données, responsable de la réception | EXT-09 |
| Volumétrie (taille des lots d'envoi, `async`) | EXT-11 |
| Forme exacte des conflits et du statut HTTP d'un `WARNING` par version | Laboratoire MDH-03 / MDH-07 |
| Effet de `dataSet` en paramètre de requête pour un import JSON | Laboratoire MDH-03 |

## Sources

- API DHIS2 2.40, Data : <https://docs.dhis2.org/cs/develop/using-the-api/dhis-core-version-240/data.html>
- Notes de mise à jour 2.38 : <https://docs.dhis2.org/ar/implement/software-release-information/dhis2-core-releases/dhis-core-version-238/upgrade-notes.html>
- Notes de version 2.41 : <https://dhis2.github.io/dhis2-releases/releases/2.41>
- Jetons d'accès personnels : <https://docs.dhis2.org/en/use/user-guides/dhis-core-version-240/working-with-your-account/personal-access-tokens.html>
- Communauté DHIS2 : <https://community.dhis2.org/t/datavaluesets-import-behaviour/58393>, <https://community.dhis2.org/t/error-when-importing-data-into-version-2-40-2-snapshot/56356>, <https://community.dhis2.org/t/error-on-data-import-a-valid-dataset-is-required/51607>
