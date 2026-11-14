# Jeu synthétique d'acceptation MDP → DHIS2 (spécification)

Programme MDP–DHIS2, tâches MDH-05, MDH-06 et MDH-07. Rédigé par le data steward DTM (`dtm-data-governance`) le 14 novembre 2026, à partir du dépôt à la révision `b1cf1b0`. Ce document est une **spécification**, pas le jeu lui-même. Sa réalisation en fixtures et en tests revient aux propriétaires : `ingestion` pour les charges KoBo, `integration-qa` pour les nouveaux tests DHIS2, `analytics` et `workflow-reports` pour les corrections qui en découleraient. Aucun test n'a été exécuté pour l'écrire. La colonne « Test existant » indique seulement qu'un test portant sur ce comportement **existe** dans le dépôt, pas qu'il passe.

## 1. Principes

- **Tout est fictif** : projet, formulaires, unités, sites, identifiants DHIS2 et valeurs. Aucun nom, téléphone, date de naissance ou réponse réelle. Les identifiants DHIS2 ci-dessous ont le format d'un UID (11 caractères), mais ce sont des **marques de substitution** qui ne correspondent à aucune instance. Ils ne doivent jamais être confondus avec les UID du ministère (EXT-06).
- **Passer par le vrai chemin** : à la différence du jeu de démonstration, qui écrit `submissions` directement (`packages/db/scripts/demo/seed.ts`), les charges du jeu d'acceptation doivent entrer par `ingestSubmission` (webhook ou rattrapage simulé). C'est ainsi que l'unicité, les révisions, les exclusions, la normalisation, la quarantaine et la qualité sont réellement exercées.
- **Deux sorties attendues par cas** : côté MDP (soumissions, drapeaux, lots, agrégats, masquage, audit) et côté DHIS2. Côté DHIS2, on attend la charge `dataValueSets` d'un **essai à blanc** (`mode: dry_run`, aucun réseau), et pour les cas d'envoi, la réponse du faux serveur (`apps/worker/integrations/test/fake-dhis2.ts`) puis du laboratoire isolé (MDH-03). **Jamais** une instance nationale.
- **Comportement actuel ≠ comportement souhaité** : quand le code actuel donne un résultat que la gouvernance juge à arbitrer, les deux sont écrits. Le comportement souhaité reste une **proposition** jusqu'à décision (référence EXT-xx).

## 2. Configuration commune du jeu (fictive)

| Élément | Valeur |
|---|---|
| Projet | `acc-dhis2` « Acceptation DHIS2 (synthétique) », `settings.analytics.minCellSize = 5`, flux de validation par défaut (états exportables : `validated` et `published`) |
| Formulaire | `acc_fmr`, rattaché au projet. Champs : `observed_at` (datetime, obligatoire), `site` (select, obligatoire), `direction` (select `entry`/`exit`, obligatoire), `place_label` (texte), `nom_enumerateur` (texte), `test_vih` (select oui/non). Normalisation : `time = {field: observed_at, timezone: Indian/Antananarivo}`, `place = {labelField: place_label, siteField: site}`, `subject.kind = individual`, `excludeFields = [nom_enumerateur, test_vih]`, `requiredFields = [observed_at, site, direction]`, `duplicateKey = [site, direction]` |
| Géographie | Région `ACC-R1`. Districts `ACC-D1`, `ACC-D2`, `ACC-D3`, `ACC-D4` (parent `ACC-R1`). Sites `ACC-S1` (dans `ACC-D2`) et `ACC-S2` (dans `ACC-D2`) |
| Identifiants DHIS2 fictifs | `ACC-D1` → `OUaccD00001`, `ACC-D2` → `OUaccD00002`, `ACC-D3` → `OUaccD00003`, `ACC-R1` → `OUaccR00001`. `ACC-D4` **sans** identifiant. `ACC-S1` porte `OUaccS00001` dans `sites.dhis2_org_unit_id` |
| Indicateurs | `acc_entries` : `count`, filtre `direction = entry`, `formKey = acc_fmr`. `acc_completeness` : `ratio` × 100, numérateur `_complete = yes`, dénominateur `exists _complete` |
| Cible d'export | `kind: dhis2`, `periodType: weekly`, `liveEnabled: false` (essai à blanc) ; correspondances `acc_entries` → `DEaccEntr01` (`transform: {integer: true}`), `acc_completeness` → `DEaccComp01` (`transform: {decimals: 1}`) |
| Période de référence | Semaine ISO 2026-W10 (lundi 2 mars au dimanche 8 mars 2026), DHIS2 `2026W10`. Semaine suivante : 2026-W11 (`2026W11`) |
| Fond de jeu | 100 entrées valides dans `ACC-D3`, 40 dans `ACC-D2` (30 via `ACC-S1`, 10 via `ACC-S2`), toutes observées en W10, lot hebdomadaire `validated`. Chaque cas part de ce fond et ne décrit que ce qu'il ajoute |

Charge de référence attendue pour le fond seul (essai à blanc W10, `acc_entries`) :

```json
{ "dataValues": [
  { "dataElement": "DEaccEntr01", "orgUnit": "OUaccD00002", "period": "2026W10", "value": "40" },
  { "dataElement": "DEaccEntr01", "orgUnit": "OUaccD00003", "period": "2026W10", "value": "100" }
] }
```

## 3. Cas d'acceptation

Pour chaque cas, l'**entrée** est une liste de charges KoBo fictives (seuls les champs utiles sont montrés ; `_uuid`, `meta/rootUuid` et `_submission_time` sont toujours présents).

### 3.1 Doublons

| ID | Entrée fictive | Attendu MDP | Attendu DHIS2 | Test existant |
|---|---|---|---|---|
| D-1 Doublon technique | La même charge `{_uuid: "acc-d1-0001", observed_at: "2026-03-04T10:00", site: "ACC-S1", direction: "entry"}` est reçue par le webhook **puis** par le rattrapage | Une seule ligne `submission_keys` et `submissions` ; la seconde réception est journalisée `duplicate` (`ingestion_log`) ; `acc_entries` (`ACC-D2`, W10) = 41 | `OUaccD00002` / `2026W10` = `"41"` (une fois) | `apps/worker/ingestion/test/ingestion.test.ts` « pulls what the webhook never delivered, without duplicating what it did » |
| D-2 Doublon suspecté (deux saisies) | Deux charges d'`_uuid` différents et de `rootUuid` différents, mêmes `site: ACC-S1`, `direction: entry`, `observed_at: 2026-03-05T09:00` | Deux soumissions ; la seconde porte `duplicate_of` et le drapeau `duplicate_suspected`. `duplicates` = 1. **Actuel** : `acc_entries` (`ACC-D2`) = 42, les deux comptées | **Actuel** : `"42"`. **À décider** (EXT-04) : exclure les doublons suspectés non arbitrés (`"41"`) ou les transmettre | Détection : `apps/worker/ingestion/test/trust.test.ts` « suspects a duplicate when another record of the project has the same signature, never a revision of the same one ». Effet sur l'export : **absent** |
| D-3 Révision n'est pas doublon | Charge A (`_uuid: acc-d3-a`, `rootUuid: acc-d3-root`), puis révision B (`_uuid: acc-d3-b`, même `rootUuid`, `deprecatedID: acc-d3-a`), même contenu | A `superseded_by = B`, aucun `duplicate_suspected` ; `acc_entries` +1 seulement ; `submission.revised` (empreintes) | `+1` une seule fois | `trust.test.ts` (même test que D-2, partie « never a revision ») ; `ingestion.test.ts` « keeps one live revision… counts once in analytics » |

### 3.2 Retards

| ID | Entrée fictive | Attendu MDP | Attendu DHIS2 | Test existant |
|---|---|---|---|---|
| R-1 Arrivée tardive sur lot validé | Après validation du lot W10 : `{observed_at: "2026-03-04T08:00", _submission_time: "2026-03-07T08:00Z", site: ACC-S1, direction: entry}` | `delay_hours` = 72 (promptitude non atteinte). Le lot W10 fermé n'est pas modifié : lot de suite `…-2` en `provisional`, audit `dataset.auto_followup`. L'agrégat W10 tous états = 41, l'agrégat validé = 40 | **Actuel** : `OUaccD00002` = `"40"`, sans signal de partiel (manque M-7). Après validation du lot de suite et nouvel export : `"41"` (mise à jour `CREATE_AND_UPDATE`, même clé) | Lot de suite : `packages/db/test/batching.test.ts` « adds late arrivals to the open batch… opens a follow-up for a closed batch ». Délai : `apps/worker/ingestion/test/quality.test.ts` « is the time from the observation to the submission… ». Export partiel : **absent** |
| R-2 Arrivée après l'export planifié | Cible `trigger: scheduled` hebdomadaire. W10 exportée le 9 mars ; la charge de R-1 arrive le 20 mars et son lot de suite est validé le 21 mars | Comme R-1 | **Actuel** : le planificateur n'exporte que les périodes terminées depuis le dernier passage (`missedPeriods`), donc W10 n'est pas renvoyée automatiquement. Il faut un export manuel de W10. **À décider** : réexport automatique d'une période dont la validation change. Voir aussi M-15 (`on_publish` sans appelant) | Rattrapage des périodes manquées : `apps/worker/integrations/test/export.test.ts` « queues every period missed while the worker was stopped, oldest first (audit DH-04) ». Réexport après validation tardive : **absent** |

### 3.3 Valeurs manquantes

| ID | Entrée fictive | Attendu MDP | Attendu DHIS2 | Test existant |
|---|---|---|---|---|
| V-1 Champ obligatoire vide | 10 charges de `ACC-D3` en W10 avec `direction: ""` (les autres champs sont remplis) | `completeness` < 1 et drapeau `incomplete` sur les 10 ; elles ne comptent pas dans `acc_entries` (filtre `direction = entry`). `acc_completeness` (`ACC-D3`, W10) = 100 / 110 × 100 = 90,9 | `DEaccEntr01` / `OUaccD00003` = `"100"` ; `DEaccComp01` / `OUaccD00003` = `"90.9"` | Complétude : `quality.test.ts`, `trust.test.ts` « stores delay, completeness and rule flags, and exposes them to analytics ». Export d'un ratio de qualité : **absent** (les exports ne testent que des fixtures `arrivals` et `share_women`) |
| V-2 Date d'observation absente | `{observed_at: "", _submission_time: "2026-03-06T07:00Z", site: ACC-S1, direction: entry}` | Drapeau `event_time_from_submission`, `observed_on` = 2026-03-06 (fuseau du formulaire), `delay_hours` nul, exclue du dénominateur de promptitude ; comptée dans `acc_entries` W10 | `OUaccD00002` = `"41"` | `ingestion/test/quality.test.ts` « …unknown without an observation time » ; `pure.test.ts` (lecture des dates) |
| V-3 Lieu non résolu | 3 charges `{site: "", place_label: "Lieu-Inconnu-ACC", direction: entry}` en W10 | `location_status = quarantined`, une ligne `location_quarantine` ; comptées au total national, dans aucun district. Après création de l'alias `Lieu-Inconnu-ACC` → `ACC-D1` et retraitement : `ACC-D1` = 3, audit `quarantine.resolve` | Avant résolution : aucune valeur pour `OUaccD00001`, rien ne signale l'omission (M-4). Après résolution : `ACC-D1` = 3 < 5 est **masquée**, et `ACC-D2` (base 40, la plus petite restante) est masquée en secondaire. Charge : seul `OUaccD00003` = `"100"`, exclusions `suppressed: 2` | Quarantaine : `ingestion.test.ts` « quarantines an unknown label, keeps the submission, and re-integrates it once mapped ». Effet sur l'export : **absent** |

### 3.4 Révisions et suppressions KoBo

| ID | Entrée fictive | Attendu MDP | Attendu DHIS2 | Test existant |
|---|---|---|---|---|
| K-1 Révision qui change la valeur sur lot validé | Une soumission de `ACC-D3` (lot W10 `validated`) est révisée dans KoBo : `direction: entry` → `exit` | Nouvelle révision vivante ; composition changée, donc le lot repasse `under_review` dans la même transaction (`dataset.reopened`, empreintes avant et après) ; notification `dataset_changed_after_validation` | Pendant la revue, les lignes de `ACC-D3` W10 ne sont plus exportables : le point `OUaccD00003` / `2026W10` est **retiré** (`importStrategy=DELETE`) au prochain export complet si `retractRemoved = true` (défaut, à arbitrer EXT-08). Après revalidation : `"99"` | Réouverture : `trust.test.ts` « keeps a KoBo edit of a validated record, journals it and sends the batch back to review » ; `packages/db/test/snapshots.test.ts` « sends a validated batch back to review… ». Retrait : `export.test.ts` « removes from DHIS2 the values the platform no longer has… (audit DH-03) », simulé au niveau de la ligne fournisseur |
| K-2 Suppression dans KoBo | Une soumission de `ACC-D2` disparaît de la liste KoBo (réconciliation) | `kobo_deleted_at` renseigné, `submission.deleted_in_kobo`, lot W10 rouvert | Comme K-1 : retrait de `OUaccD00002` au prochain export complet, puis `"39"` après revalidation | `trust.test.ts` « reopens a published batch when the reconciliation finds a deletion… » ; `ingestion.test.ts` « soft-deletes what KoBo no longer lists… restores a reappearing record » |
| K-3 Restauration | La soumission de K-2 réapparaît dans KoBo | `kobo_deleted_at` remis à NULL, `submission.restored_in_kobo`, composition modifiée, lot rouvert | Après revalidation : `"40"` | Mêmes tests que K-2 |
| K-4 Disparition massive | Lors d'une réconciliation, 60 % des soumissions de `acc_fmr` manquent (liste partielle simulée) | Aucune suppression logique ; alerte ; agrégats inchangés | Rien à retirer ; charge identique au fond | `ingestion.test.ts` « does not flag a mass deletion coming from a partial listing, and alerts instead » |
| K-5 Révision tardive plus ancienne | Une révision plus ancienne arrive après la révision vivante | La révision vivante ne change pas ; lot gelé non rouvert | Aucun changement | `trust.test.ts` « does not reopen a frozen batch for a late, older revision that changes nothing it holds » ; `ingestion.test.ts` « recognises the latest revision whatever the order of arrival » |

### 3.5 Déplacement de jour

| ID | Entrée fictive | Attendu MDP | Attendu DHIS2 | Test existant |
|---|---|---|---|---|
| J-1 Révision qui change de semaine | Une soumission de `ACC-D3` observée le dimanche `2026-03-08T18:00` (W10, lot W10 `validated`) est révisée en `2026-03-09T08:00` (lundi, W11) | W10 de `ACC-D3` = 99, W11 = 1. Le jour quitté est recalculé à la minute suivante (migration 0087). La révision vivante **reprend le lot de la précédente** (ADR-0010) : elle reste dans le lot W10, rouvert, alors qu'elle est observée en W11 | **Actuel** : W10 retiré puis `"99"` après revalidation. W11 : `OUaccD00003` = `"1"`, mais base 1 < 5 donc **masquée**, aucune valeur. Si W11 contient d'autres validées, le chiffre W11 reste partiel tant que le lot W10 est en revue. **À vérifier** par un test : la composition du lot ne suit pas la semaine d'observation | Recalcul du jour quitté : `apps/worker/analytics/test/binding.test.ts` « recomputes the day a record left at once, not only at the nightly reconcile (0087) ». Lot qui ne suit pas la date : **absent** |
| J-2 Frontière de minuit et fuseau | (a) `observed_at: "2026-03-08T23:30"` sans fuseau ; (b) `observed_at: "2026-03-08T22:30:00Z"` | (a) lue dans `Indian/Antananarivo` → 8 mars, W10. (b) 22:30Z = 9 mars 01:30 heure locale → **9 mars, W11** | (a) compte dans `2026W10` ; (b) dans `2026W11` | `ingestion/test/pure.test.ts` « keeps a date-only answer as that date and reads naive datetimes in the form zone » ; `analytics/test/unit.test.ts` « computes ISO weeks and months without time-zone drift ». Cas (b) de bout en bout : **absent** |
| J-3 Changement d'année ISO | Observation le `2026-12-31` (jeudi, semaine ISO 2026-W53) et le `2027-01-01` | Semaine ISO calculée par `date_trunc('week')` (lundi) | Identifiants `2026W53` pour les deux dates (l'année ISO l'emporte sur l'année civile) | `formatPeriodId` : `export.test.ts` « formats DHIS2 period ids » ; `demo-dhis2-feed.test.ts` « formats the platform periods as DHIS2 identifiers ». Cette date précise : **absent** |

### 3.6 Petits effectifs

| ID | Entrée fictive | Attendu MDP | Attendu DHIS2 | Test existant |
|---|---|---|---|---|
| S-1 Masquage primaire et secondaire | Ajouter 3 entrées W10 dans `ACC-D1` (fond : `ACC-D2` 40, `ACC-D3` 100) | Écran : `ACC-D1` masqué (« < 5 »), total national 143 non masqué. Rapports et export : `ACC-D1` primaire, `ACC-D2` secondaire | Charge : seul `OUaccD00003` = `"100"` ; `summary.excluded.suppressed = 2` | `export.test.ts` « never transmits a small cell, nor the cell that would reveal it (R-NF-15) » ; `analytics/test/unit.test.ts` « never hides the national total, hides small units with one secondary cell per level… » |
| S-2 Seuil durci | `minCellSize` passe de 5 à 50 après un premier export | Les cellules sous 50 sont masquées partout, et le flux ne sert plus son cache | Au prochain export complet : `OUaccD00002` (40) est retiré de DHIS2 (`retractRemoved`) ; il reste `OUaccD00003` | Flux : `feed.test.ts` « never answers 304 nor serves the cache after a stricter small-cell threshold (SEC-04) ». Retrait DHIS2 sur changement de seuil : **absent** |
| S-3 Masquage entre niveaux | Variante sans le fond : `ACC-R1` ne compte que 3 entrées W10 au total. On ajoute une région fictive `ACC-R2` (`OUaccR00002`) avec un district `ACC-D5` (`OUaccD00005`) de 100 entrées. Export avec `unitCodes: [ACC-R1, ACC-D5]` | Fournisseur (groupe indicateur × niveau) : `ACC-R1` masquée, seule de son niveau, donc pas de secondaire possible ; `ACC-D5` visible dans le groupe district | **Actuel probable** : `buildPoints` regroupe par indicateur tous niveaux confondus. Il voit une seule cellule masquée et masque `ACC-D5`, d'où une charge vide (manque M-10). **À établir** par le test, puis à arbitrer avec le privacy-officer : masquage voulu ou excès | **absent** |
| S-4 Ventilation sous le seuil | Indicateur `breakdown` sur `direction` avec 4 réponses dans `ACC-D1` | Toutes les catégories de `ACC-D1` masquées | Non exporté : le fournisseur exclut les `breakdown` (M-14) | `analytics/test/unit.test.ts` « hides every category of a breakdown whose base is below the threshold, as the screens do ». Exclusion à l'export : **absent** |

### 3.7 Unités sans correspondance DHIS2

| ID | Entrée fictive | Attendu MDP | Attendu DHIS2 | Test existant |
|---|---|---|---|---|
| U-1 District sans identifiant | 20 entrées W10 dans `ACC-D4` (aucun `dhis2_org_unit_id`, aucune correspondance de cible) | Agrégat présent, visible à l'écran | Aucun point pour `ACC-D4` : `summary.excluded.unit_not_mapped = 1`, aucune valeur devinée | `apps/worker/integrations/test/demo-dhis2-feed.test.ts` « builds the dataValueSets of a month without sending anything, with orgUnits from the geographic reference » |
| U-2 Correspondance de cible prioritaire | Correspondance de cible `ACC-D3` → `OUaccD00099`, alors que le référentiel porte `OUaccD00003` | — | Point émis vers `OUaccD00099` | Comportement de `points.ts` (`unitMap` avant `externalUnitId`) : test dédié **absent** (voir `export.test.ts` pour les correspondances) |
| U-3 Deux unités sur le même orgUnit | `ACC-D1` et `ACC-D3` portent tous deux `OUaccD00003` dans le référentiel | — | Aucune des deux valeurs n'est envoyée : `target_conflict` × 2. La saisie par la console est refusée (`422 duplicate_mapping`) | `export.test.ts` « refuses two indicators on the same target element… (audit DH-02) » (collision d'éléments ; collision d'unités par le référentiel : **absent**) |
| U-4 Site avec orgUnit | `ACC-S1` porte `OUaccS00001` | Agrégat par site présent à l'écran | **Actuel** : aucun point de site, le fournisseur n'exporte que les unités administratives (M-14). **À décider** (EXT-07) | **absent** |

### 3.8 Période fermée et période incohérente

| ID | Entrée fictive | Attendu MDP | Attendu DHIS2 | Test existant |
|---|---|---|---|---|
| P-1 Période fermée dans DHIS2 | Laboratoire (MDH-03) : `dataSet` fictif avec expiration dépassée ou période verrouillée pour `2026W10` ; export **réel vers le labo** du fond W10 | Tâche `failed` (ou `partial` si une partie est importée) sans nouvelle tentative ; registre non mis à jour pour les valeurs refusées ; audit `export.job.complete` avec l'erreur. **Souhaité** (MDH-06) : préflight qui détecte la fermeture et l'annonce avant l'envoi | Réponse de conflit ou `ERROR` du labo. Le texte exact du message est **à relever sur le labo** : ne pas le figer avant | **absent** : `fake-dhis2.ts` ne simule pas de période fermée |
| P-2 Type de période incohérent | Export manuel de la période `2026-03-01 → 2026-03-31` vers la cible hebdomadaire | **Actuel** : accepté. **Souhaité** : refus `422` ou découpage en semaines (MDH-06, EXT-07) | **Actuel** : point `2026W9` portant la valeur du **mois entier** (identifiant dérivé de la date de début, manque M-11) | `formatPeriodId(MARCH, "weekly") === "2026W9"` est vérifié dans `demo-dhis2-feed.test.ts`, sans export de ce cas : **absent** |
| P-3 Lot non exportable | Lot W10 de `ACC-D2` en `under_review` | Lignes `ACC-D2` exclues | Pas de point `OUaccD00002`. Une tâche demandant explicitement l'état `under_review` est refusée (`422 state_not_exportable`) | `export.test.ts` « refuses a state that is not exportable and never transmits it (R-VW-4) », « excludes rows whose state is outside the list even when a provider ignores the filter » |
| P-4 Valeur partielle | `ACC-S1` (30 entrées) dans un lot `validated`, `ACC-S2` (10 entrées) dans un autre lot en `under_review`, même district `ACC-D2`, même semaine | Agrégat tous états = 40 ; validé = 30 | **Actuel** : `OUaccD00002` = `"30"`, sans aucun signal (M-7). **À décider** (EXT-09) : retenir le point, ou l'envoyer en l'annonçant | **absent** |

### 3.9 Données personnelles (contrôle transverse)

| ID | Entrée fictive | Attendu MDP | Attendu DHIS2 | Test existant |
|---|---|---|---|---|
| I-1 Champs exclus | Une charge W10 avec `nom_enumerateur: "Enquêteur Fictif"` et `test_vih: "yes"` | Champs absents de `ingestion_inbox` (formulaire rattaché) et de `submissions.payload` | La charge `dataValueSets` ne contient que des identifiants et des agrégats : aucune chaîne `Fictif`, `test_vih` ou `nom_` | `ingestion.test.ts` « applies the form's exclusion before the body reaches the inbox… », « drops excluded questions, also inside groups and repeat items… » ; `demo-dhis2-feed.test.ts` (recherche `password\|secret\|enumerator\|phone` dans la charge) |

## 4. Couverture et suite à donner

| Couvert par un test existant | Partiellement | Absent |
|---|---|---|
| D-1, D-3, V-2, K-1 à K-5, S-1, U-1, P-3, I-1 | D-2, R-1, R-2, V-1, V-3, J-1, J-2, J-3, S-2, S-4, U-2, U-3 | S-3, U-4, P-1, P-2, P-4 |

Ordre de réalisation proposé, à décider par la session principale et le delivery-lead :

1. **Fixtures** (`ingestion`) : les charges des sections 3.1 à 3.5 et 3.9, rejouées par `ingestSubmission`, plus le référentiel `ACC-*`.
2. **Tests d'export sans réseau** (`integration-qa`) : P-2, P-4, S-3, U-2, U-3 (référentiel), U-4, S-2. Les résultats « actuels » y sont figés comme constat, puis mis à jour quand une décision change le comportement.
3. **Laboratoire** (MDH-03 et MDH-07) : P-1 et les retraits K-1 et K-2, seulement après arbitrage de `retractRemoved` (EXT-08).

Rien de ce jeu ne doit être chargé sur l'instance de démonstration ni sur une instance nationale.
