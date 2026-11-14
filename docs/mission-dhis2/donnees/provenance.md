# Provenance des données : de KoBo à DHIS2

Programme MDP–DHIS2, tâches MDH-01 et MDH-06. Rédigé par le data steward DTM (`dtm-data-governance`) le 14 novembre 2026, par lecture statique du dépôt à la révision `b1cf1b0`. Aucun test n'a été exécuté pour ce document : les tests cités **existent** dans le dépôt, mais leur succès n'est établi que par la CI d'une PR. Les « manques » sont des constats à vérifier par les agents propriétaires (`ingestion`, `analytics`, `workflow-reports`, `data-core`). Ce document ne modifie aucun code.

## 1. Vue d'ensemble

```mermaid
flowchart LR
  K[KoBo\nsoumission] --> R[Réception\nwebhook, rattrapage,\nréconciliation]
  R --> S[Soumission\nunicité _uuid,\nrévisions, exclusions]
  S --> N[Normalisation\ndate, lieu, effectif,\nqualité]
  N -->|lieu inconnu| Q[Quarantaine]
  Q -->|alias, retraitement| N
  N --> L[Lot\nregroupement auto]
  L --> W[Validation\n3 niveaux, gel,\nréouverture]
  N --> A[Agrégats\njour, semaine, mois\n× niveaux × état]
  W --> A
  A --> M[Masquage\nprimaire + secondaire]
  M --> X[Export DHIS2\nmapping, essai à blanc,\nenvoi, retrait, registre]
```

## 2. Matrice étape par étape

Légende de la colonne « Tracé » : **audit** = `audit_events`, en écriture seule et exporté chaque jour (ADR-0022 §8) ; **journal** = table de suivi opérationnel, hors audit.

### Étape 1 : collecte KoBo (hors plateforme)

| | |
|---|---|
| Entrée → sortie | Formulaire XLSForm (FMR, FMS) → soumission KoBo (`_uuid`, `_id`, `meta/rootUuid`, `_submission_time`, `__version__`, `_validation_status`) |
| Contrôle qualité existant | Contraintes du XLSForm côté KoBo, hors du dépôt. Import hors ligne d'un XLSForm pour préparer la configuration : `apps/worker/ingestion/src/xlsform.ts`, préréglages `presets/normalisation-presets.ts` |
| Tracé | `form.import_xlsform`, `form.import_xlsform_version`, `form.attach`, `form.map`, `form.update` (audit) |
| Manques | La version réelle des formulaires DTM et leur mode de collecte (agrégé par groupe ou individuel) sont à confirmer (EXT-01). Le jeu de démonstration **n'utilise pas** les questionnaires réels (champs fictifs). |

### Étape 2 : réception

| | |
|---|---|
| Entrée → sortie | Webhook `POST /api/ingestion/webhook?asset=` (secret en en-tête), rattrapage planifié (API v2) ou réconciliation quotidienne → ligne `ingestion_inbox` (webhook) puis tâche pg-boss qui ne porte que l'identifiant |
| Contrôle qualité existant | Secret du webhook ; exclusion des champs personnels **avant** l'écriture dans l'inbox si le formulaire est connu et rattaché, sinon `raw_personal_data_possible = true`, traitement prioritaire et purge à 48 h (`apps/worker/ingestion/src/webhook.ts`, `inbox.ts`). Rattrapage avec reprise et attente croissante (`catchup.ts`). Garde des URL sortantes (`packages/db/src/outbound.ts`) |
| Tracé | `ingestion_log` (journal : succès, `duplicate`, `failure`), `ingestion.failure`, `connector.update`, `connector.webhook_secret.rotate` (audit). Le contenu n'est jamais journalisé |
| Tests existants | `apps/worker/ingestion/test/ingestion.test.ts` : « refuses a missing or wrong secret… », « processes a queued reference from the inbox… », « applies the form's exclusion before the body reaches the inbox… (ADR-0027) », « deletes inbox rows past their fallback life… », « pulls what the webhook never delivered, without duplicating what it did » ; `pure.test.ts` : « prepares a webhook body for the inbox… » |
| Manques | Le corps d'un formulaire inconnu peut contenir des données personnelles jusqu'à 48 h (risque accepté, ADR-0027). |

### Étape 3 : soumission (identité, unicité, révisions)

| | |
|---|---|
| Entrée → sortie | Charge KoBo → `submission_keys` (unicité `kobo_uuid`) et `submissions` (partitionnée par mois). Charge **minimisée** (`minimiseForStorage`), empreinte `payload_sha256` |
| Contrôle qualité existant | Rejet sans `_uuid` (`invalid_payload`) ; rejet d'un `_uuid` déjà connu (`duplicate`). Une seule révision vivante par soumission KoBo : la précédente est marquée `superseded_by`, sous verrou consultatif (`ingest.ts`, `applySupersession`) |
| Tracé | `submission.revised` (empreintes seulement, jamais le contenu) ; `noteSourceChange` dans la même transaction (étape 7) |
| Tests existants | `ingestion.test.ts` : « keeps a submission with an uuid only in meta/instanceID, and rejects one without any », « keeps one live revision, keeps the old one for audit… counts once in analytics », « recognises the latest revision whatever the order of arrival », « agrees on one live revision when two revisions arrive at the same time », « drops excluded questions, also inside groups and repeat items, by webhook and by catch-up » |
| Manques | **M-1** : `_validation_status` KoBo est stocké mais n'influence ni le comptage, ni le lot, ni l'export. Une soumission « non approuvée » dans KoBo compte comme les autres. Règle à décider avec l'OIM (EXT-09). |

### Étape 4 : normalisation et qualité

| | |
|---|---|
| Entrée → sortie | Charge minimisée → colonnes `event_at`, `event_date` (donc `observed_on`), lieu (`unit_id`, `site_id`, `location_status`), sujet (`subject_kind`, `subject_count`, `subject`), qualité (`delay_hours`, `completeness`, `duplicate_of`, `quality_flags`) |
| Contrôle qualité existant | Date : champ configuré, sinon `end`, `start`, `today`, sinon date d'envoi, dans le fuseau du formulaire. Drapeaux `event_time_invalid`, `event_time_fallback`, `event_time_from_submission`, `event_time_future`, `event_time_implausible` (`normalise.ts`). Effectif : `subject_count_invalid`. Lieu : `location_missing`, `location_from_point`, `site_unit_mismatch` (`geo-resolve.ts`). Qualité (ADR-0019, `quality.ts`) : complétude sur les questions obligatoires (exclues non comptées), délai d'envoi, doublon suspecté par signature `duplicateKey` + date + lieu (`findDuplicate`), règles `range`, `required`, `regex`, `outlier`. Un échec de normalisation garde la ligne en `normalisation_status = 'error'`, qui sort des agrégats |
| Tracé | Pas d'audit par soumission (volume) : la trace est dans les colonnes et `quality_flags`. Retraitement : `form.reprocess` (audit) ; configuration : `form.update` |
| Tests existants | `apps/worker/ingestion/test/quality.test.ts` (complétude, délai, règles, signature) ; `trust.test.ts` : « stores delay, completeness and rule flags, and exposes them to analytics », « suspects a duplicate when another record of the project has the same signature, never a revision of the same one », « flags an outlier… », « computes the metrics of earlier submissions when the form is reprocessed… » ; `pure.test.ts` : « keeps a date-only answer as that date and reads naive datetimes in the form zone » ; `xlsform.test.ts` : normalisation d'un enregistrement FMR et FMS synthétiques |
| Manques | **M-2** : un doublon suspecté reste **compté** dans tous les indicateurs et dans l'export. Aucune règle d'exclusion ni décision humaine n'est tracée par doublon. **M-3** : seuil de masquage et comptage portent sur des **enregistrements**, alors que le préréglage FMR compte des **groupes** (effectif dans `subject_count`). Aucun indicateur du dépôt ne somme `_subject_count`. |

### Étape 5 : quarantaine géographique

| | |
|---|---|
| Entrée → sortie | Lieu non résolu → `location_status = 'quarantined'`, ligne `location_quarantine`. La soumission est **conservée** |
| Contrôle qualité existant | Résolution par libellé, alias, point dans un polygone ou site (`geo-resolve.ts`) ; résolution par un administrateur avec création d'alias et retraitement (`quarantine.ts`). Les lignes de quarantaine ne sont jamais supprimées |
| Tracé | `quarantine.resolve`, `geo.alias.add` et `geo.alias.remove`, `geo.unit.*`, `geo.site.*`, `geo.units.import` (audit) ; drapeau `location_mapped_manually` |
| Tests existants | `ingestion.test.ts` : « quarantines an unknown label, keeps the submission, and re-integrates it once mapped », « keeps submissions without any place as 'missing' and never deletes quarantine rows » |
| Manques | **M-4** : un enregistrement en quarantaine compte au total national (et au site), jamais dans une unité. Son effet sur un export par district est une **omission silencieuse** jusqu'à la résolution. **M-5** : résoudre la quarantaine ou retraiter la géographie **ne rouvre pas** un lot gelé (ADR-0019, Conséquences). Un chiffre validé peut donc changer d'unité sans nouvelle validation. **M-6** : l'indicateur `unresolved_locations` lit un champ synthétique (`location_unresolved`) au lieu du statut réel (voir `dictionnaire.md` §2.2). |

### Étape 6 : lots

| | |
|---|---|
| Entrée → sortie | Soumissions utilisables sans lot → lots par période (semaine ISO par défaut) et par formulaire ou site (`packages/db/src/batching.ts`, ADR-0012) |
| Contrôle qualité existant | Un lot n'accepte de soumissions qu'en `ingested` ou `provisional`. Une arrivée tardive sur un lot fermé ouvre un **lot de suite** (`-2`, `-3`…). Exécutions concurrentes sérialisées |
| Tracé | `dataset.auto_create`, `dataset.auto_attach`, `dataset.auto_followup`, `dataset.submissions_attach`, `dataset_batching.rule_update` (audit) |
| Tests existants | `packages/db/test/batching.test.ts` : « groups unbatched submissions by ISO week and form… », « adds late arrivals to the open batch, never moves linked submissions, and opens a follow-up for a closed batch », « serialises concurrent runs… » |
| Manques | Voir M-7 : un lot de suite non validé rend partielle la valeur exportable de la période. |

### Étape 7 : validation, gel et réouverture

| | |
|---|---|
| Entrée → sortie | Lot → états `provisional`, `under_review`, `regional_review`, `validated`, `published` (ou `rejected`). Photographie de la composition (`dataset_snapshots`, SHA-256) à la validation et à la publication |
| Contrôle qualité existant | Règle des quatre yeux, trois niveaux (ADR-0025). `noteSourceChange` : une révision, suppression ou restauration KoBo qui change la composition d'un lot gelé le renvoie en `under_review` dans la même transaction (ADR-0019, `packages/db/src/snapshots.ts`) |
| Tracé | `dataset.transition`, `dataset.snapshot`, `dataset.reopened` (empreintes avant et après), `dataset.source_changed`, `dataset.record_corrected`, `dataset.regional_decision`, `dataset.regional_export` (audit) ; `submission.deleted_in_kobo`, `submission.restored_in_kobo` |
| Tests existants | `packages/db/test/snapshots.test.ts` : « freezes the composition when a batch is validated, then published… », « sends a validated batch back to review when a KoBo change alters its composition… », « leaves a frozen batch alone when its composition did not change… », « names the batches and compositions behind the figures of a period » ; `ingestion/test/trust.test.ts` : « keeps a KoBo edit of a validated record, journals it and sends the batch back to review », « does not reopen a frozen batch for a late, older revision that changes nothing it holds », « reopens a published batch when the reconciliation finds a deletion… » |
| Manques | La règle de réouverture automatique est acceptée côté CBC et reste à présenter à l'OIM (ADR-0019, statut). |

### Étape 8 : cycle de vie KoBo (réconciliation)

| | |
|---|---|
| Entrée → sortie | Liste KoBo du formulaire → `kobo_deleted_at` (suppression logique), restauration, `validation_status`, récupération des révisions manquantes (`catchup.ts`, `reconcileForm`) |
| Contrôle qualité existant | Garde-fou : rien n'est supprimé si plus de la moitié d'un formulaire disparaît d'un coup (alerte à la place). Pas de réconciliation avant un premier passage complet |
| Tracé | `submission.deleted_in_kobo`, `submission.restored_in_kobo`, réouverture de lot (étape 7) |
| Tests existants | `ingestion.test.ts` : « soft-deletes what KoBo no longer lists, stores the validation status, fetches an edit and restores a reappearing record », « does not flag a mass deletion coming from a partial listing, and alerts instead », « skips a form whose first full pass is not complete » |
| Manques | Le délai de détection d'une suppression est d'un intervalle de réconciliation (quotidien par défaut). Un export lancé entre-temps transmet encore la valeur supprimée. |

### Étape 9 : agrégats

| | |
|---|---|
| Entrée → sortie | Vue `analytics_observations` (lignes utilisables, `normalisation_status = 'ok'`, état du lot) → `indicator_aggregates` (indicateur × grain jour/semaine/mois × niveau pays/région/district/commune/site × état × catégorie : `value`, `denominator`, `n_records`) |
| Contrôle qualité existant | Recalcul incrémental des jours sales chaque minute ; jour **quitté** par un enregistrement déplacé recalculé aussitôt (migration 0087, `analytics_moved_days`) ; reconstruction nocturne de contrôle (`apps/worker/analytics/src/compute.ts`, `jobs.ts`). Les définitions sont validées par schéma (`indicatorDefinitionSchema`). `rejected` n'est jamais compté |
| Tracé | `indicator.create`, `indicator.update`, `indicator.archive` (audit, `version` incrémentée, `rebuildPending`) ; `indicator_runs` et `asOf` (fraîcheur) |
| Tests existants | `apps/worker/analytics/test/compute.test.ts` : « builds every grain, level and state from configuration », « stores ratios as additive numerator and denominator », « recomputes only changed days when a lot changes state », « matches a full rebuild exactly (incremental == reconcile) », « rebuilds an indicator whose definition changed » ; `binding.test.ts` : « derives the geography chain, the lot state and the form key; hides unusable records », « recomputes the day a record left at once… (0087) » ; `unit.test.ts` : « computes ISO weeks and months without time-zone drift » |
| Manques | **M-8** : la vue ne publie pas `location_status`, d'où M-6. |

### Étape 10 : masquage des petits effectifs

| | |
|---|---|
| Entrée → sortie | Valeurs par unité (base = `n_records`) → valeurs masquées (`suppressed: true`, `null`) |
| Contrôle qualité existant | Seuil `settings.analytics.minCellSize` (5 par défaut). Masquage primaire et secondaire par indicateur × niveau dans le fournisseur (`apps/worker/analytics/src/providers.ts`, `suppressValues`, `batches.getRows`), puis à nouveau par indicateur dans `buildPoints` (`apps/worker/integrations/src/export/points.ts`, `suppression.ts`) ; total national jamais masqué ; catégories d'une ventilation masquées ensemble |
| Tracé | Exclusions comptées par motif (`summary.excluded.suppressed`) dans la tâche d'export ; cache du flux invalidé quand le seuil se durcit |
| Tests existants | `integrations/test/export.test.ts` : « never transmits a small cell, nor the cell that would reveal it (R-NF-15) » ; `analytics/test/unit.test.ts` : « never hides the national total, hides small units with one secondary cell per level, and keeps sites apart », « hides every category of a breakdown whose base is below the threshold… » ; `integrations/test/feed.test.ts` : « never answers 304 nor serves the cache after a stricter small-cell threshold (SEC-04) » ; `analytics/test/read.test.ts` : « fills the side panel and applies the small-cell floor » |
| Manques | **M-9** : la suppression secondaire est simple (une cellule par groupe). Elle n'empêche pas les déductions croisées entre niveaux ou entre périodes (ADR-0022, Conséquences). Or l'export peut transmettre des régions et des districts d'une même période. **M-10** : les groupes diffèrent entre le fournisseur (indicateur × niveau) et `buildPoints` (indicateur, tous niveaux confondus). Si un niveau n'a qu'une cellule masquée sans candidate secondaire, `buildPoints` peut masquer une cellule d'**un autre niveau**. C'est sûr pour la confidentialité, mais cela peut retirer une valeur sans raison lisible : à confirmer par un test (`jeu-acceptation.md`, cas S-3). Le seuil 5 est un choix de la plateforme, pas une règle nationale (EXT-04). |

### Étape 11 : export DHIS2

| | |
|---|---|
| Entrée → sortie | Agrégats masqués → points (`dataElement`, `orgUnit`, `period`, options) → `dataValueSets` JSON → `POST /api/dataValueSets` (`CREATE_AND_UPDATE` par défaut) → registre `export_ledger` (clé de point, empreinte de la valeur) |
| Contrôle qualité existant | Cible désactivée ou `liveEnabled = false` : envoi réel refusé, essai à blanc seul. États exportables revérifiés à l'exécution. Exclusions motivées : `state_not_exportable`, `no_mapping`, `unit_not_mapped`, `no_value`, `period_mismatch`, `suppressed`, `target_conflict`. Lecture stricte de la réponse DHIS2 (statut explicite et comptes complets, sinon échec). Nouvelles tentatives sur 429 et 5xx, aucune sur 401, 403 ou conflit. Envoi différentiel (registre). Retrait des valeurs disparues par `importStrategy=DELETE` lors d'un export complet. Rattrapage des périodes manquées (`apps/worker/integrations/src/export/service.ts`, `points.ts`, `periods.ts`, `connectors/dhis2.ts`) |
| Tracé | `export_target.create`, `export_target.update`, `export_target.test`, `export_mapping.replace`, `export_unit_mapping.replace`, `export.dry_run.request`, `export.job.request`, `export.job.complete` (cible, mode, issue, `payloadSha256`, nombre de lignes, **lots et empreintes de composition**), `export.job.retry_scheduled`, `export.payload.download` (audit) ; `export_jobs.summary` (exclusions, réponse d'import, `toRetract`, `retracted`) |
| Tests existants | `integrations/test/export.test.ts` (essai à blanc, états non exportables, renvoi sans doublon, conflits, DH-01 à DH-04, rattrapage planifié) ; `demo-dhis2-feed.test.ts` : « builds the dataValueSets of a month without sending anything, with orgUnits from the geographic reference » ; faux serveur `test/fake-dhis2.ts` |
| Manques | Voir la liste qui suit. |

Manques de l'étape 11 :

- **M-7, valeur partielle non signalée** : la valeur d'une unité et d'une période est la somme des **seuls** enregistrements aux états exportables (`facts.ts`, filtre d'état). Si une partie de la période est encore en revue (lot de suite, lot rouvert, lot d'un autre site), la valeur part **diminuée**, sans motif d'exclusion, sans drapeau et sans `toRetract`. Le test DH-03 simule ce cas au niveau de la ligne entière (`dataState`), pas au niveau d'une partie des enregistrements. Décision à prendre (EXT-09) : attendre que toute la période soit validée, ou envoyer un partiel annoncé.
- **M-11, type de période non contrôlé** : `formatPeriodId` dérive l'identifiant de la **date de début** selon le type de la cible, sans vérifier que la période demandée a cette longueur. Un mois exporté vers une cible hebdomadaire part comme `2026W9` avec la valeur du mois entier (le test `demo-dhis2-feed.test.ts` affirme `formatPeriodId(MARCH, "weekly") === "2026W9"` sans exporter ce cas). `period_mismatch` ne peut pas se produire avec le fournisseur actuel, qui recopie la période demandée.
- **M-12, période fermée DHIS2** : aucun contrôle préalable de l'expiration ou du verrouillage du `dataSet` (période close). Le rejet DHIS2 (conflit ou `ERROR`) donne `partial` ou `failed` sans nouvelle tentative, ce qui est correct, mais aucun motif spécifique n'est donné, et le faux serveur ne simule pas ce cas. À traiter dans le préflight (MDH-06).
- **M-13, suppressions distantes actives par défaut** : `retractRemoved` vaut `true` par défaut (`dhis2.ts`). Or `DECISIONS.md` (EXT-08) et `TEAM.md` demandent « aucune suppression distante » avant décision. Le garde-fou réel est `liveEnabled = false` par défaut. À arbitrer par la DG et `workflow-reports` : défaut `false`, ou contrôle explicite au passage en réel.
- **M-14, niveaux non exportables** : le fournisseur n'exporte ni les sites (malgré `sites.dhis2_org_unit_id` et la mention des « points de suivi » dans `docs/runbooks/dhis2.md`), ni le total national, ni les `breakdown`. Sans régions ni communes nommées, il ne prend que les districts. À aligner sur EXT-07.
- **M-15, déclencheur « à la publication » sans appelant** : `enqueueOnPublishExports` (`service.ts`) n'est appelé nulle part dans le code applicatif (recherche textuelle sur `apps/` et `packages/` hors tests). Une cible `trigger = on_publish` ne recevrait donc aucune tâche. Constat à confirmer par `workflow-reports`.
- **M-16, double comptage d'unités** : deux unités avec le même `dhis2_org_unit_id` sont exclues (`target_conflict`). En revanche, une région **et** ses districts envoyés ensemble se cumulent dans DHIS2 si l'instance agrège les niveaux. Point à confirmer avec le ministère (EXT-06, EXT-07).

## 3. Traçabilité d'un chiffre transmis (chaîne de preuve existante)

1. `export.job.complete` (audit) : `payloadSha256`, nombre de lignes, lots `{id, code, sha256}`.
2. `dataset_snapshots` : identifiants triés des soumissions de chaque lot et SHA-256 (`dataset_composition`).
3. `submissions` : `payload_sha256`, `superseded_by`, `kobo_deleted_at`, `quality_flags` ; `submission.revised` pour les révisions.
4. Configuration : `indicator.update` (version de la définition), `export_mapping.replace`, `export_unit_mapping.replace`, `form.update` (normalisation).

**Limite** : la liste des lots d'une tâche est calculée pour le **projet et la période** (`compositionsForScope`), pas par point transmis. Rien ne dit quels lots alimentent **une** valeur `dataElement × orgUnit`. Il faudrait la conserver si le ministère demande une traçabilité au point (EXT-09).

## 4. Synthèse des manques et propriétaires proposés

| ID | Manque | Propriétaire du correctif | Décision externe |
|---|---|---|---|
| M-1 | `_validation_status` KoBo ignoré | ingestion / analytics | EXT-09 |
| M-2 | Doublons suspectés comptés | analytics (option d'indicateur) | EXT-04 |
| M-3 | Enregistrements comptés, pas des personnes ; seuil en enregistrements | analytics (configuration) | EXT-04 |
| M-4 | Quarantaine : omission par unité | ingestion (préflight : nombre de lignes non localisées par période) | — |
| M-5 | Changement de géographie sans réouverture du lot | data-core | EXT-09 |
| M-6 / M-8 | `unresolved_locations` synthétique ; statut de lieu absent de la vue | data-core (vue), analytics | — |
| M-7 | Valeur partielle exportée sans signal | workflow-reports + analytics | EXT-09 |
| M-9 / M-10 | Suppression secondaire simple ; groupes différents entre fournisseur et export | workflow-reports, privacy-officer | EXT-04, EXT-10 |
| M-11 | Type de période non contrôlé | workflow-reports (MDH-06) | EXT-07 |
| M-12 | Période fermée DHIS2 non anticipée | workflow-reports, dhis2-specialist (MDH-06) | EXT-05 |
| M-13 | `retractRemoved` actif par défaut | workflow-reports | EXT-08 |
| M-14 | Sites, national et ventilations non exportables | workflow-reports + analytics | EXT-07 |
| M-15 | Export `on_publish` sans appelant | workflow-reports | — |
| M-16 | Cumul possible de niveaux dans DHIS2 | dhis2-specialist | EXT-06, EXT-07 |
| — | Le jeu de démo écrit `submissions` directement (`packages/db/scripts/demo/seed.ts`) et ne passe ni par la réception, ni par la normalisation, ni par la quarantaine | dtm-data-governance (spécification), ingestion (fixtures) | — |
