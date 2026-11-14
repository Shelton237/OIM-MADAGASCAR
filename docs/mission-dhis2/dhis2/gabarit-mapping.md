# Gabarit de correspondance MDP → DHIS2 (CSV / Excel) (MDH-02, entrée de MDH-05)

**Auteur :** agent `dhis2-specialist` · **Date :** 14 novembre 2026 · **Statut : règles proposées.** L'import de fichier n'existe pas encore dans MDP : les correspondances passent aujourd'hui par l'API JSON (`PUT /api/integrations/export-targets/:id/mappings` et `/unit-mappings`, `docs/api/integrations.md`). Ce gabarit en est la forme tabulaire ; il sera implémenté par `workflow-reports` / `frontend` (MDH-05), schémas par `data-core`.

## 1. Structure

Un classeur Excel (`.xlsx`) à trois feuilles, ou trois fichiers CSV de même nom :

| Feuille / fichier | Rôle | Cible dans MDP |
|---|---|---|
| `cible` | Une ligne : paramètres DHIS2 de la cible | `config` de la cible d'export (sans secret) |
| `indicateurs` | Une ligne par indicateur MDP transmis | `export_mappings` |
| `unites` | Une ligne par unité MDP transmise | `export_unit_mappings` (prioritaire sur `admin_units.dhis2_org_unit_id`) |

Format : CSV UTF-8 (BOM accepté), RFC 4180, séparateur `;` ou `,` déclaré à l'import (jamais deviné) ; Excel : première ligne = en-têtes exacts, valeurs saisies en texte, aucune formule.

### 1.1 Feuille `cible`

| Colonne | Obligatoire | Règle |
|---|---|---|
| `nom_cible` | oui | Nom de la cible MDP existante (le fichier ne crée pas de cible). |
| `mode` | oui | `FICTIF`, `LABO` ou `NATIONAL`. Doit correspondre au marquage de la cible. |
| `type_periode` | oui | `daily`, `weekly`, `monthly`, `quarterly`, `yearly`. |
| `dataset_uid` | non | UID DHIS2 ; vide = pas de rattachement. |
| `strategie_import` | oui | `CREATE_AND_UPDATE` uniquement. |
| `retractation_auto` | oui | `false`. `true` refusé sans `reference_decision` EXT-08. |
| `reference_decision` | si `NATIONAL` ou `retractation_auto = true` | Référence écrite (CR d'atelier, annexe). Jamais remplie par un agent. |

### 1.2 Feuille `indicateurs`

| Colonne | Obligatoire | Règle |
|---|---|---|
| `code_indicateur_mdp` | oui | Code d'un indicateur actif du projet. |
| `dataelement_uid` | oui | UID DHIS2. |
| `coc_uid` | non | UID ; vide = combo par défaut, **à confirmer** par le préflight en ligne (P-ON-04). |
| `aoc_uid` | non | UID ; vide = combo d'attribut par défaut (P-ON-05). |
| `echelle` | oui | Nombre fini ; `1` si aucune conversion. |
| `entier` | oui | `oui` / `non`. |
| `decimales` | si `entier = non` | Entier 0–10. |
| `actif` | oui | `oui` / `non`. |
| `statut` | oui | `FICTIF`, `HYPOTHESE`, `VALIDE_EXT`. |
| `source` | si `VALIDE_EXT` | Référence de la liste fournie par le ministère (EXT-06). |
| `commentaire` | non | Texte libre, sans donnée personnelle. |

### 1.3 Feuille `unites`

| Colonne | Obligatoire | Règle |
|---|---|---|
| `code_unite_mdp` | oui | Code d'une unité du référentiel géographique du pays. |
| `niveau_mdp` | oui | `region`, `district`, `commune`, `site` : contrôle de cohérence avec le référentiel. |
| `orgunit_uid` | oui | UID DHIS2. |
| `statut`, `source`, `commentaire` | comme ci-dessus | |

## 2. Validations (toutes avant enregistrement, fichier entier accepté ou refusé)

| ID | Règle | Sévérité |
|---|---|---|
| G-01 | En-têtes exacts, feuilles présentes, aucune colonne inconnue | Bloquant |
| G-02 | Aucune cellule commençant par `=`, `+`, `-`, `@`, tabulation ou retour chariot ; aucune formule Excel | Bloquant |
| G-03 | UID au format `^[A-Za-z][A-Za-z0-9]{10}$` | Bloquant |
| G-04 | Énumérations respectées (`mode`, `type_periode`, `oui`/`non`, `statut`) ; `vrai`, `1`, `x` refusés | Bloquant |
| G-05 | `code_indicateur_mdp` et `code_unite_mdp` connus du projet / pays | Bloquant |
| G-06 | `type_periode` identique au type de la planification de la cible | Bloquant |
| G-07 | `strategie_import = CREATE_AND_UPDATE` ; `retractation_auto = false` sauf décision référencée | Bloquant |
| G-08 | Identifiants fictifs (préfixe `FICT`) seulement si `mode = FICTIF` ; aucun identifiant `FICT` si `mode ≠ FICTIF` | Bloquant |
| G-09 | `mode = NATIONAL` : toutes les lignes actives en `VALIDE_EXT` avec `source` | Bloquant |
| G-10 | `niveau_mdp` conforme au référentiel | Bloquant |
| G-11 | Indicateur actif sans `entier = oui` alors qu'il s'agit d'un compte | Avertissement |
| G-12 | Indicateurs actifs du projet absents du fichier | Avertissement (liste) |
| G-13 | Écart avec `admin_units.dhis2_org_unit_id` existant pour une même unité | Avertissement (la feuille l'emporte, écart affiché) |

## 3. Conflits bloquants

1. Un même `code_indicateur_mdp` sur deux lignes.
2. Deux lignes **actives** avec le même triplet (`dataelement_uid`, `coc_uid`, `aoc_uid`) — vide compte comme « combo par défaut ».
3. Un même `code_unite_mdp` sur deux lignes.
4. Un même `orgunit_uid` pour deux unités MDP (dans la feuille, ou avec un `dhis2_org_unit_id` du référentiel d'une autre unité).
5. Un même point DHIS2 visé par une autre cible du même projet vers la même instance (même origine) — à défaut d'implémentation, avertissement.
6. Fichier `NATIONAL` importé dans une cible marquée laboratoire, ou l'inverse.

Un conflit refuse **tout** le fichier : aucune ligne n'est retenue partiellement. Le rapport liste chaque ligne en cause (feuille, numéro de ligne, colonne, valeur, règle).

## 4. Valeurs jamais devinées

- Aucun rapprochement par **nom** ou **code** d'indicateur, d'élément, d'unité ou de combo : seuls les UID saisis comptent.
- Aucun COC/AOC rempli automatiquement, même « par défaut » : la cellule vide est conservée vide et vérifiée en ligne.
- Aucune unité DHIS2 déduite de la hiérarchie (district → région) ni d'une unité voisine.
- Aucun type de période déduit des données ; aucune période « la plus proche ».
- Aucune transformation (échelle, arrondi) déduite de l'unité de mesure.
- Une cellule obligatoire vide est une erreur, jamais une valeur par défaut.
- Aucune ligne « corrigée » silencieusement (espaces internes, casse des UID) : seuls les espaces en début et fin sont retirés, et l'opération est signalée.

## 5. Mode entièrement fictif

Pour travailler avant les ateliers sans aucun UID réel :

- `mode = FICTIF` dans la feuille `cible`, cible MDP marquée laboratoire, `liveEnabled = false`, URL fictive (`https://dhis2.exemple.test`), `retractation_auto = false`.
- Tous les UID commencent par `FICT` (lettre initiale, 11 caractères, valides au format DHIS2) ; ils ne correspondent à aucune instance.
- Les essais à blanc MDP et un laboratoire synthétique (MDH-03) peuvent les consommer ; le contrôle G-08 / P-OFF-20 interdit leur envoi ailleurs.

## 6. Exemple 100 % fictif

Codes MDP repris des jeux de test synthétiques du dépôt ; **tous les UID sont FICTIFS** et inventés pour l'exemple.

`cible.csv`

```csv
nom_cible;mode;type_periode;dataset_uid;strategie_import;retractation_auto;reference_decision
DHIS2 laboratoire (FICTIF);FICTIF;monthly;FICTds00001;CREATE_AND_UPDATE;false;
```

`indicateurs.csv`

```csv
code_indicateur_mdp;dataelement_uid;coc_uid;aoc_uid;echelle;entier;decimales;actif;statut;source;commentaire
entries;FICTde00001;;;1;oui;;oui;FICTIF;;FICTIF - entrées, combo par défaut à vérifier
exits;FICTde00002;FICTcc00001;;1;oui;;oui;FICTIF;;FICTIF - sorties ventilées
share_women;FICTde00003;FICTcc00002;FICTac00001;100;non;1;non;FICTIF;;FICTIF - inactif
```

`unites.csv`

```csv
code_unite_mdp;niveau_mdp;orgunit_uid;statut;source;commentaire
MG-ANA;region;FICTou00001;FICTIF;;FICTIF
MG-ATS;region;FICTou00002;FICTIF;;FICTIF
```

Correspondance JSON obtenue (forme de l'API actuelle) :

```json
{ "mappings": [
  { "indicatorCode": "entries", "targetElement": "FICTde00001", "targetOptions": {}, "transform": { "scale": 1, "integer": true }, "enabled": true },
  { "indicatorCode": "exits", "targetElement": "FICTde00002", "targetOptions": { "categoryOptionCombo": "FICTcc00001" }, "transform": { "scale": 1, "integer": true }, "enabled": true },
  { "indicatorCode": "share_women", "targetElement": "FICTde00003", "targetOptions": { "categoryOptionCombo": "FICTcc00002", "attributeOptionCombo": "FICTac00001" }, "transform": { "scale": 100, "integer": false, "decimals": 1 }, "enabled": false }
] }
```

Charge d'essai à blanc attendue pour mars 2026 (valeurs fictives) :

```json
{ "dataValues": [
  { "dataElement": "FICTde00001", "orgUnit": "FICTou00001", "period": "202603", "value": "900" },
  { "dataElement": "FICTde00002", "orgUnit": "FICTou00001", "period": "202603", "value": "410", "categoryOptionCombo": "FICTcc00001" }
] }
```

Exemples de rejet sur ce même fichier : remplacer `FICTou00002` par `FICTou00001` → conflit 4 ; mettre `share_women` actif avec `FICTde00002` / `FICTcc00001` → conflit 2 ; passer `mode` à `NATIONAL` → G-08 et G-09 ; écrire `retractation_auto = true` → G-07.

## 7. Points ouverts

- Liste réelle des indicateurs, éléments, combos et unités : EXT-04, EXT-06, EXT-07.
- Marquage « laboratoire / national » d'une cible : n'existe pas dans le schéma actuel (`export_targets`) ; ajout à décider (data-core, migration additive).
- Format d'échange préféré par le ministère (Excel, CSV, export de métadonnées DHIS2) : à demander en atelier (MDH-13).
