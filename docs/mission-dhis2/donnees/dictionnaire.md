# Dictionnaire des indicateurs MDP (état du dépôt)

Programme MDP–DHIS2, tâches MDH-05 et MDH-13. Rédigé par le data steward DTM (`dtm-data-governance`) le 14 novembre 2026, par lecture du dépôt à la révision `b1cf1b0` (branche `feature/mdh-passe-1`). Aucun test n'a été exécuté pour ce document. Seule la CI d'une PR fait foi.

## 0. Portée et avertissements

- Ce dictionnaire ne recense **que les indicateurs effectivement définis dans le dépôt**. Il n'invente aucun indicateur du ministère, aucune définition DTM officielle et aucun identifiant DHIS2.
- **Le seul endroit du dépôt qui crée des indicateurs à l'exécution est le jeu de démonstration** : `packages/db/scripts/demo/config.ts` (fonction `indicatorSpecs()`), écrit en base par `packages/db/scripts/demo/seed.ts`. Aucune migration et aucun préréglage ne crée d'indicateur. Les préréglages des questionnaires réels FMR et FMS (`apps/worker/ingestion/src/presets/normalisation-presets.ts`) décrivent seulement la **normalisation** (temps, lieu, effectif, attributs, exclusions). Ils ne définissent **aucun indicateur**.
- Tous les formulaires et toutes les valeurs de la démonstration sont **synthétiques** (`docs/ops/demo-data.md`, ADR-0009). Leurs noms de champs (`direction`, `origin_group`…) **ne sont pas** ceux des XLSForms DTM réels (`type_mouvement`, `m0641_fmr_fmp_code`…). Le dictionnaire décrit donc la mécanique réelle de la plateforme, appliquée à une configuration fictive. Avant tout raccordement, les indicateurs devront être redéfinis sur les questionnaires réels (décision EXT-04).
- La colonne « Équivalent ministère / DHIS2 » vaut partout **« à confirmer (EXT-04/EXT-06) »** (`docs/mission-dhis2/DECISIONS.md`).
- Les indicateurs de test (`arrivals`, `share_women`… dans `apps/worker/integrations/test/fixtures.ts` et `apps/worker/analytics/test/helpers.ts`) sont des jeux d'essai. Ils ne sont jamais écrits dans une base hors des tests et ne figurent pas ci-dessous.
- **Écart relevé** : `config.ts` définit **38** indicateurs (20 + 4 tranches sexe × âge + 14 questions de santé), alors que `docs/ops/demo-data.md` en annonce 35. La correction de la fiche revient au propriétaire (`data-core`, ou l'orchestrateur pour les fichiers transverses).

## 1. Règles communes à tous les indicateurs (mécanique du code)

| Sujet | Règle constatée | Fichier |
|---|---|---|
| Unité de compte (granularité) | Un **enregistrement** = une soumission KoBo **utilisable** : `normalisation_status = 'ok'`, `superseded_by IS NULL`, `kobo_deleted_at IS NULL`, projet renseigné. `count` compte des enregistrements, **pas des personnes** : l'effectif normalisé (`_subject_count`) n'est lu que si un indicateur `sum` le désigne explicitement, ce qu'aucun indicateur du dépôt ne fait. | `packages/db/migrations/0079_read_path_indexes.up.sql` (vue `analytics_observations`), `apps/worker/analytics/src/metrics.ts` |
| États comptés | Tous les états **sauf `rejected`**. Un enregistrement sans lot est en état `ingested`. Les écrans peuvent se limiter à « validé + publié » (`validatedOnly`). Les exports DHIS2 ne prennent que les états exportables de la cible : **`validated` et `published` par défaut**. | `metrics.ts` (`baseConditions`), `packages/shared/src/workflow.ts` (`DEFAULT_EXPORTABLE_STATES`) |
| Date de rattachement | `observed_on` = date d'observation normalisée (champ `time.field` du formulaire, fuseau `Indian/Antananarivo` par défaut), à défaut date d'envoi KoBo dans ce fuseau (drapeau `event_time_from_submission`). | `apps/worker/ingestion/src/normalise.ts` (`normaliseTime`), vue `analytics_observations` |
| Périodicités calculées | Agrégats stockés par **jour**, puis cumulés par **semaine ISO (lundi)** et par **mois** (`indicator_aggregates.grain`). | `apps/worker/analytics/src/compute.ts` (`rollup`) |
| Périodicités d'export DHIS2 | `daily` (AAAAMMJJ), `weekly` (AAAAWn, semaine ISO), `monthly` (AAAAMM), `quarterly` (AAAAQn), `yearly` (AAAA). Le type de période de la cible l'emporte. L'identifiant est calculé **à partir de la date de début** de la période demandée, et rien ne vérifie que la longueur de la période correspond à ce type (voir `jeu-acceptation.md`, cas P-2). | `apps/worker/integrations/src/export/periods.ts` (`formatPeriodId`) |
| Niveaux géographiques calculés | `country` (total national), `region`, `district`, `commune` (chaîne déduite de l'unité résolue ou de l'unité du site), `site`. Un enregistrement en quarantaine (lieu non résolu) compte au national et, s'il porte un site, au site. Il ne compte dans aucune région, aucun district et aucune commune. | `metrics.ts` (`buildFactSelect`), vue `analytics_observations` |
| Niveaux exportés vers DHIS2 | **Unités administratives seulement**. Par défaut, **tous les districts**. Les régions et communes ne partent que si elles sont nommées dans `unitCodes`. Le total national (`*`), les **sites** et les **indicateurs `breakdown`** ne sont **jamais** exportés par le fournisseur actuel, même si `sites.dhis2_org_unit_id` existe et si `docs/runbooks/dhis2.md` mentionne les points de suivi. | `apps/worker/analytics/src/providers.ts` (`batches.getRows`, `valuesFor`, `indicatorsOf`) |
| Code d'unité et correspondance DHIS2 | Code d'unité = `COALESCE(national_code, iom_code)`. L'identifiant DHIS2 vient de la correspondance par cible (`export_unit_mappings`), sinon de `admin_units.dhis2_org_unit_id`. Faute de l'un ou l'autre, la valeur est exclue (`unit_not_mapped`) : rien n'est deviné. | `providers.ts`, `apps/worker/integrations/src/export/points.ts` |
| Seuil de masquage | `projects.settings.analytics.minCellSize`, **5 par défaut** (`DEFAULT_MIN_CELL_SIZE`), 5 dans la démo. Le seuil porte sur le **nombre d'enregistrements** (`n_records`) d'une cellule, pas sur un nombre de personnes. | `packages/shared/src/analytics.ts`, `apps/worker/analytics/src/read.ts` (`minCellSize`) |
| Masquage à l'écran | Cellule masquée (`suppressed: true`, valeur `null`) si `0 < base < seuil` pour les unités, sites, panneaux, ventilations et détails agrégés. **Non masqués** : total national, couches choroplèthe et symboles de la carte (`docs/api/analytics.md`, § Conventions). | `apps/worker/analytics/src/read.ts`, `contract.ts` |
| Masquage en sortie (rapports, IA, flux validé, DHIS2) | Masquage **primaire** `0 < base < seuil`, puis masquage **secondaire** : si une seule cellule d'un groupe (indicateur × niveau) est masquée, la cellule de plus petite base l'est aussi. Le total national n'est jamais masqué. Pour une `breakdown`, toutes les catégories sont masquées si la base est sous le seuil. Dans l'export, `buildPoints` réapplique la règle par indicateur (défense en profondeur), et le motif d'exclusion est `suppressed`. | `apps/worker/integrations/src/suppression.ts`, `apps/worker/analytics/src/providers.ts` (`suppressValues`), `points.ts` |
| Valeur exportée | Somme des **seuls enregistrements aux états exportables** de l'unité et de la période. Si une partie des enregistrements d'une même unité et d'une même période est encore en revue (lot de suite, lot rouvert), la valeur envoyée est **partielle et rien ne le signale** dans la charge (voir `provenance.md`, manque M-7). | `apps/worker/analytics/src/facts.ts` (`queryFacts`, filtre `f.state = ANY(states)`) |
| Doublons suspectés | Ils sont **signalés** (`_duplicate = yes`, drapeau `duplicate_suspected`) mais **restent comptés** dans tous les indicateurs. | `apps/worker/ingestion/src/quality.ts`, vue `analytics_observations` |
| Statut de validation KoBo | `_validation_status` est stocké (`submissions.validation_status`) mais **n'est lu par aucun indicateur ni aucun export**. | `apps/worker/ingestion/src/ingest.ts`, recherche négative dans `apps/worker/analytics/src`, `apps/worker/integrations/src` |

Abréviations des colonnes de la section 2 :

- **Périodicités** : J = jour, S = semaine ISO, M = mois (agrégats). Les exports DHIS2 acceptent en plus T (trimestre) et A (année), recalculés à partir des jours.
- **Niveaux** : P = pays, R = région, D = district, C = commune, Si = site.
- **Masquage standard** : règle de la section 1. Les indicateurs « Non exportable » sont des `breakdown`, que le fournisseur d'export exclut.
- **Fichier source** : `packages/db/scripts/demo/config.ts` pour toutes les lignes (libellés des questions de santé dans `packages/db/scripts/demo/questions.ts`).
- **Équivalent ministère / DHIS2** : « à confirmer (EXT-04/EXT-06) » pour **toutes** les lignes.

## 2. Indicateurs présents (projet de démonstration `mpox-demo`)

### 2.1 Flux et activité (`count`)

| Code | Libellé (FR) | Source KoBo (formulaire / champ) | Granularité | Agrégation | Dénominateur | Ventilations | Périodicités | Niveaux | Masquage | Équivalent ministère / DHIS2 |
|---|---|---|---|---|---|---|---|---|---|---|
| `observed` | Voyageurs observés | `demo_fmr` (registre FMR synthétique), aucun filtre | enregistrement (1 ligne = 1 voyageur dans la démo) | `count` | sans objet | temps, site, unité (détail : `site`, `direction`, `observed_at`) | J/S/M | P, R, D, C, Si | standard ; exportable | à confirmer (EXT-04/EXT-06) |
| `interviews` | Entretiens réalisés | `demo_fms` (enquête FMS synthétique), aucun filtre | enregistrement (1 entretien) | `count` | sans objet | temps, site, unité | J/S/M | P, R, D, C, Si | standard ; exportable | à confirmer (EXT-04/EXT-06) |
| `entries` | Entrées | `demo_fmr`, filtre `direction = entry` | enregistrement | `count` | sans objet | temps, site, unité ; carte (couche « Flux ») | J/S/M | P, R, D, C, Si | standard ; carte non masquée ; exportable | à confirmer (EXT-04/EXT-06) |
| `exits` | Sorties | `demo_fmr`, filtre `direction = exit` | enregistrement | `count` | sans objet | idem `entries` | J/S/M | P, R, D, C, Si | standard ; carte non masquée ; exportable | à confirmer (EXT-04/EXT-06) |
| `active_points` | Points de suivi actifs | `demo_sup` (journal de supervision synthétique), filtre `record_type = site_opening` | enregistrement du journal | `count` | sans objet | temps, site, unité | J/S/M | P, R, D, C, Si | standard ; exportable mais sans sens hors démo | à confirmer (EXT-04/EXT-06) |
| `open_alerts` | Alertes ouvertes | `demo_sup`, filtre `record_type = alert` ET `alert_status = open` | enregistrement du journal | `count` | sans objet | temps, site, unité | J/S/M | P, R, D, C, Si | standard ; ne reflète pas les alertes du moteur (`docs/ops/demo-data.md`) | à confirmer (EXT-04/EXT-06) |
| `fms_f_15_30` | Femmes de 15 à 30 ans | `demo_fms`, `sex = female` ET `age_band = 15_30` | entretien | `count` | sans objet | temps, site, unité | J/S/M | P, R, D, C, Si | standard ; exportable | à confirmer (EXT-04/EXT-06) |
| `fms_m_15_30` | Hommes de 15 à 30 ans | `demo_fms`, `sex = male` ET `age_band = 15_30` | entretien | `count` | sans objet | idem | J/S/M | P, R, D, C, Si | standard ; exportable | à confirmer (EXT-04/EXT-06) |
| `fms_f_30_plus` | Femmes de 30 ans et plus | `demo_fms`, `sex = female` ET `age_band = 30_plus` | entretien | `count` | sans objet | idem | J/S/M | P, R, D, C, Si | standard ; exportable | à confirmer (EXT-04/EXT-06) |
| `fms_m_30_plus` | Hommes de 30 ans et plus | `demo_fms`, `sex = male` ET `age_band = 30_plus` | entretien | `count` | sans objet | idem | J/S/M | P, R, D, C, Si | standard ; exportable | à confirmer (EXT-04/EXT-06) |

### 2.2 Qualité des données

| Code | Libellé (FR) | Source | Granularité | Agrégation | Dénominateur | Ventilations | Périodicités | Niveaux | Masquage | Équivalent ministère / DHIS2 |
|---|---|---|---|---|---|---|---|---|---|---|
| `completeness` | Complétude | tous formulaires du projet (`formKey` nul) ; clé calculée `_complete` (colonne `submissions.completeness`, ADR-0019) | enregistrement | `ratio` × 100 : numérateur `_complete = yes` | enregistrements dont `_complete` existe (formulaire avec questions obligatoires connues) | temps, site, unité | J/S/M | P, R, D, C, Si | standard (base = enregistrements du numérateur ou du dénominateur) ; exportable | à confirmer (EXT-04/EXT-06) |
| `timeliness` | Promptitude (moins de 24 h) | tous formulaires ; `_delay_hours` (colonne `submissions.delay_hours`) | enregistrement | `ratio` × 100 : numérateur `_delay_hours < 24` | enregistrements dont `_delay_hours` existe (heure d'observation connue) | temps, site, unité | J/S/M | P, R, D, C, Si | standard ; exportable | à confirmer (EXT-04/EXT-06) |
| `duplicates` | Doublons détectés | tous formulaires ; `_duplicate = yes` (colonne `submissions.duplicate_of`) | enregistrement | `count` | sans objet | temps, site, unité | J/S/M | P, R, D, C, Si | standard ; exportable | à confirmer (EXT-04/EXT-06) |
| `unresolved_locations` | Enregistrements sans lieu résolu | tous formulaires ; champ **`location_unresolved` du contenu synthétique**, écrit par le générateur de démo | enregistrement | `count` | sans objet | temps, site, unité | J/S/M | P, Si (un lieu non résolu n'a pas d'unité) | standard ; exportable | à confirmer (EXT-04/EXT-06) |

> **Limite connue de `unresolved_locations`** : sur des données réelles, le champ `location_unresolved` n'existe pas. La plateforme connaît le statut `submissions.location_status = 'quarantined'`, mais la vue `analytics_observations` ne l'expose pas dans `data` (seuls `_delay_hours`, `_completeness`, `_complete`, `_duplicate`, `_flags` et `_subject_count` le sont). Cet indicateur afficherait 0 hors démo. À reprendre par `analytics`, et par `data-core` pour la vue.

### 2.3 Répartitions (`breakdown`, non exportables vers DHIS2 en l'état)

Pour toutes ces lignes :

- **Agrégation** : une valeur par réponse, plus la catégorie `*` (base = enregistrements ayant répondu) et la catégorie « manquant ».
- **Dénominateur des parts** : la base de la question, sauf mention contraire.
- **Périodicités** : J, S et M.
- **Niveaux** : P, R, D, C et Si.
- **Masquage** : toutes les catégories sont masquées si la base est inférieure au seuil, plus le masquage secondaire.
- **Export** : **non exportable** (exclu par `indicatorsOf`).
- **Équivalent ministère / DHIS2** : à confirmer (EXT-04/EXT-06).

| Code | Libellé (FR) | Source KoBo (formulaire / champ / filtre) | Liste de réponses |
|---|---|---|---|
| `origin_regions` | Principales régions d'origine | `demo_fmr` / `origin_group` / `direction = entry` | `groups` : boeny, analamanga, diana, melaky, other_regions, other_countries |
| `destination_regions` | Principales régions de destination | `demo_fmr` / `destination_group` / `direction = exit` | `groups` |
| `flow_direction` | Flux enregistrés | `demo_fmr` / `direction` | entry, exit |
| `site_origin` | Origine des flux (point de suivi) | `formKey` nul ; `origin_region` / `exists origin_region` (en pratique `demo_fms`) | `regions` : analamanga, boeny, diana, melaky, sofia, other_regions, other_countries |
| `site_destination` | Destination des flux (point de suivi) | `formKey` nul ; `destination_region` / `exists destination_region` | `regions` |
| `site_transport` | Moyens de transport (point de suivi) | `formKey` nul ; `transport_mode` / `exists transport_mode` | plane, taxi_brousse, car, ferry, sailboat, moto, bus |
| `interview_direction` | Direction des flux (entretiens) | `formKey` nul ; `direction` / `exists age_band` (donc FMS) | entry, exit |
| `sex` | Sexe des voyageurs interrogés | `formKey` nul ; `sex` / `exists sex` | female, male |
| `age_sex` | Profil démographique | `formKey` nul ; `age_sex` (champ calculé du formulaire) / `exists age_sex` | female_15_30, male_15_30, female_30_plus, male_30_plus |
| `transport_modes` | Méthodes de transport | `formKey` nul ; `transport_group` (calculé) / `exists transport_group` | bus, boat, plane, moto |
| `info_channel` | Canal d'information sur le Mpox | `demo_fms` / `info_channel` | 6 réponses (`questions.ts`) |
| `transmission_knowledge` | Connaissance du mode de transmission | `demo_fms` / `transmission_knowledge` | 6 réponses |
| `symptoms_known` | Symptômes connus du Mpox | `demo_fms` / `symptoms_known` (**choix multiple**) | 5 réponses ; une réponse par choix coché |
| `travel_reason` | Raison du voyage | `demo_fms` / `travel_reason` | 6 réponses |
| `education_level` | Niveau d'éducation | `demo_fms` / `education_level` | 6 réponses |
| `stay_duration` | Durée du séjour | `demo_fms` / `stay_duration` | 6 réponses |
| `aware_reporting` | Conscient du mécanisme de signalement | `demo_fms` / `aware_reporting` | oui / non |
| `hiv_test` | A effectué un test VIH | `demo_fms` / `hiv_test` | oui / non. **Voir l'alerte confidentialité ci-dessous** |
| `avoids_sick_contact` | Évite le contact avec des malades | `demo_fms` / `avoids_sick_contact` | oui / non |
| `protective_measures` | Utilise des mesures de protection | `demo_fms` / `protective_measures` | oui / non |
| `uses_bednet` | Dort sous moustiquaire imprégnée | `demo_fms` / `uses_bednet` | oui / non |
| `recent_cough` | Épisode de toux récent | `demo_fms` / `recent_cough` | oui / non |
| `bushmeat` | Chasse, vend ou consomme viande sauvage | `demo_fms` / `bushmeat` | oui / non |
| `travels_with_livestock` | Voyage avec du bétail | `demo_fms` / `travels_with_livestock` | oui / non |

Les 14 questions de santé ont `display.shareBase = "respondents"` et `shareRounding = "round"` : à l'écran, les parts sont rapportées à tous les répondants et arrondies une à une. Leur somme peut donc différer de 100.

> **Alerte confidentialité (à arbitrer, pas à corriger ici)** : la démo publie un indicateur `hiv_test`, alors que le préréglage du questionnaire FMS réel **exclut avant stockage** `test_vih` et `date_test_vih` (`normalisation-presets.ts`, `excludeFields`). Si l'indicateur était repris tel quel sur les données réelles, il lirait un champ absent et resterait vide. S'il était recréé en retirant l'exclusion, il ferait entrer une donnée de santé sensible. Décision à porter à EXT-03, EXT-04 et EXT-10 (privacy-officer).

## 3. Référentiel géographique et codes

| Élément | Constat | Fichier |
|---|---|---|
| Niveaux d'unités | `region`, `district`, `commune` (contrainte `admin_units_level_chk`). Il n'y a pas d'unité « pays » : le niveau `country` n'existe que dans les agrégats. | `packages/db/migrations/0020_geography.up.sql` |
| Codes portés | `national_code` (p-code COD-AB selon `docs/runbooks/import-referentiel-geo.md`), `iom_code`, `dhis2_org_unit_id`, tous facultatifs. Les sites portent `code`, `iom_code` et `dhis2_org_unit_id`. | `packages/db/src/schema-ingestion.ts` |
| Démo | Codes **synthétiques** `MG-<NOM>` (22 régions, 9 districts, pseudo-région `MG-AUTRES-PAYS`), 4 sites `DEMO-MGJ-*`. Aucun `dhis2_org_unit_id` (le test `demo-dhis2-feed.test.ts` en pose deux fictifs, `OUdemo1` et `OUdemo2`, dans sa base de test). | `docs/ops/demo-data.md`, `packages/db/scripts/demo/dataset.ts` |
| Questionnaires réels | Le lieu est lu sur `m0303/m0304/m0305_meta_adm{1,2,3}_pcode` et le site sur `m0641_fmr_fmp_code`. Le préréglage de sites `dtm-fmp-madagascar` donne des positions publiques approximatives et `dhis2OrgUnitId: null`. | `apps/worker/ingestion/src/presets/` |
| Correspondance p-code ↔ orgUnit DHIS2 | **Inconnue.** À obtenir (EXT-06, EXT-07). Rien dans le dépôt ne la fournit, et elle ne doit pas être devinée. | — |

## 4. Données individuelles

### 4.1 Ce qui existe dans la plateforme

- **Soumissions** : `submissions.payload` (JSONB) garde la charge KoBo **après** retrait des champs exclus. S'y ajoutent les colonnes normalisées : date, lieu, site, coordonnées arrondies si `geopointPrecision`, `subject` (attributs et ventilations), `collected_by` (`_submitted_by` KoBo), indicateurs de qualité et pièces jointes.
- **Accès individuel** : `GET /api/analytics/records?individual=true`, limité aux `drilldownFields` de l'indicateur. Il exige `data:edit` ou `data:validate` et il est **audité** (`analytics.drilldown_records`, `docs/api/analytics.md`). L'écran Validation montre les enregistrements d'un lot.
- **Conservation** : charges remplacées ou supprimées dans KoBo effacées après 180 jours par défaut. Minimisation des charges de plus de 24 mois par défaut (`RETENTION_RAW_PAYLOAD_MONTHS_DEFAULT`), en attente de la décision du responsable des données (ADR-0022, ADR-0027). Droit d'accès et d'effacement : `docs/runbooks/suppression-et-droit-acces.md`.

### 4.2 Ce qui est exclu avant stockage

| Mécanisme | Effet | Fichier |
|---|---|---|
| `normalisation.excludeFields` du formulaire | Questions retirées à toute profondeur (groupes, répétitions), pièces jointes de ces questions comprises, **à la réception du webhook** si le formulaire est connu et rattaché, sinon à l'ingestion. Le retrait est définitif : un retraitement ne réintroduit jamais un champ. | `apps/worker/ingestion/src/normalise.ts` (`minimiseForStorage`, `stripExcludedFields`), `inbox.ts`, ADR-0011, ADR-0027 |
| `geopointPrecision` | Coordonnées GPS arrondies (3 décimales dans les préréglages, soit environ 100 m). | `normalise.ts` (`roundGeopoints`) |
| Préréglage FMR (`dtm-fmr`) | Exclut `nom_enumerateur`, `contact_enumerateur`, `info`. | `presets/normalisation-presets.ts` |
| Préréglage FMS (`dtm-fms`) | Exclut `nom_enumerateur`, `contact_enumerateur`, `info`, `test_vih`, `date_test_vih`, `antecedent_sante`, `antecedent_autre`, `date_naissance`. | idem |
| Formulaire inconnu ou non rattaché | Corps conservé tel quel dans `ingestion_inbox` avec `raw_personal_data_possible = true`, traité en priorité, purgé au bout de 48 h au plus (`INBOX_FALLBACK_TTL_HOURS`). | `inbox.ts`, ADR-0027 |
| Formulaires de la démo | **Aucun `excludeFields`** (`formNormalisation()` dans `config.ts`) : les contenus synthétiques ne contiennent aucun champ nominatif. | `packages/db/scripts/demo/config.ts` |

Points restant à faire valider : la liste des exclusions doit l'être par le point focal protection des données de l'OIM (ADR-0011). Les préréglages sont des **propositions** modifiables dans la console. Les champs conservés par le préréglage FMS (âge, sexe, nationalité, pays de résidence, raison du voyage, connaissance du Mpox…) restent des **données individuelles pseudonymes**.

### 4.3 Ce qui sort de la plateforme aujourd'hui

- **DHIS2** : des **agrégats seulement** (`dataValueSets`), jamais une soumission. Le test `demo-dhis2-feed.test.ts` vérifie que la charge ne contient ni `password`, ni `secret`, ni `enumerator`, ni `phone`.
- **Flux de données validées** (OData/CSV) : des agrégats validés et publiés uniquement, petits effectifs masqués (ADR-0029, test `feed.test.ts` « exposes no property that could carry a person »).
- **Exports de fichiers** (`analytics.export`, `content=records`) : peuvent contenir des lignes individuelles pour les rôles autorisés, avec audit. Ce sont des exports internes, pas un flux vers le ministère.

### 4.4 Règle

**Aucun flux de données individuelles vers DHIS2 (Tracker, événements ou autre) ni vers un tiers ne doit être conçu, codé ou configuré sans décision EXT-03 formellement enregistrée** (auteur, date, référence d'atelier ou annexe contractuelle, `DECISIONS.md` § Conventions). Une telle décision ne suffit pas seule. Il faut aussi :

1. un avis du privacy-officer et une DPIA (MDH-09), conformes à la loi malgache 2014-038 et à la politique de l'OIM ;
2. une base légale et un accord de partage OIM ↔ ministère (EXT-09, EXT-10) ;
3. une liste fermée des champs et de leur minimisation, validée par le point focal protection des données ;
4. un ADR propre, puisque cela change l'architecture et les règles de sortie.

En l'absence de décision, le connecteur reste limité à `POST /api/dataValueSets` (agrégats). Les identifiants de soumission, d'enquêteur ou de lot n'entrent pas dans la charge DHIS2. Les lots et empreintes de composition restent dans le résumé de la tâche, côté MDP.

## 5. Décisions et informations à obtenir (renvoi)

| Besoin | Décision |
|---|---|
| Liste des indicateurs nationaux, définitions, dénominateurs, ventilations, seuil de diffusion (`minCellSize` = 5 est un choix de la plateforme, pas une règle du ministère) | EXT-04 |
| UID `dataElement`, `categoryOptionCombo`, `attributeOptionCombo`, `dataSet`, `orgUnit` | EXT-06 |
| Niveaux et périodes attendus (district ? région ? point d'entrée ? semaine ISO ou mois ?) | EXT-07 |
| Agrégats seulement, ou individuel | EXT-03 |
| Suppression des valeurs déjà importées (`retractRemoved`, **actif par défaut** dans `dhis2.ts`) | EXT-08 |
| Comptage en personnes (somme de `_subject_count` pour le FMR réel, qui compte des groupes) ou en enregistrements | EXT-04, puis configuration `analytics` |
