# Console d'export DHIS2 — état actuel et défauts d'ergonomie

Révision du 14 novembre 2026, agent `ux-product-designer`, branche `feature/mdh-passe-1`. Tâches : MDH-04, MDH-05, MDH-06, MDH-08 (`../BOARD.md`).

**Méthode.** Lecture du code, sans exécution de l'application ni des tests. Fichiers lus : `apps/web/features/admin/export/ExportPage.tsx`, `apps/web/features/admin/export/api.ts`, `apps/web/messages/parts/admin.fr.json` (bloc `adm.export`), routes `apps/web/app/api/(integrations)/integrations/export-*`, `apps/worker/integrations/src/export/service.ts` (`targetView`, `jobView`, `retryExportJob`, `testTargetConnection`), `apps/worker/integrations/src/export/connectors/dhis2.ts`, `apps/worker/integrations/src/export/points.ts`, `packages/shared/src/integrations.ts`, `packages/shared/src/permissions.ts`, `docs/api/integrations.md`, `docs/design/06-administration.md`. Les constats marqués **[à confirmer en exécution]** ont été déduits de la lecture ; l'agent `frontend` ou `integration-qa` doit les reproduire sur l'instance locale avec le jeu synthétique avant correction.

## 1. Ce que la console permet aujourd'hui

Page `/admin/export` (`ExportPage`), réservée à `connector:manage` (administrateur). Pour chaque cible existante, **une seule carte** empile :

| Bloc | Ce que l'écran fait | Route appelée |
|---|---|---|
| En-tête | Nom, tag « Active / Désactivée », tag « Instance de test en attente » si `liveEnabled` est faux | `GET /export-targets` |
| Fiche | Type (DHIS2, fichier plat), états exportables, identifiants (« Enregistrés · se terminent par… » ou « Aucun identifiant ») | idem |
| Réglages | Liste « Déclencheur » et case « Autoriser les envois réels » : **chaque changement est envoyé immédiatement** (PATCH), sans bouton Enregistrer ni confirmation | `PATCH /export-targets/:id` |
| Correspondance des indicateurs | Lignes de deux champs texte libres (code indicateur, élément cible) + case « Actif » + « Retirer » ; « Ajouter » ; « Enregistrer » (désactivé si une ligne est incomplète) | `GET/PUT /export-targets/:id/mappings` |
| Lancer un envoi | Libellé de période (texte libre), dates de début et de fin, « Essai à blanc », « Envoyer maintenant » (confirmation `ConfirmDialog`, désactivé si `liveEnabled` faux) | `POST /export-jobs` |
| Envois | Tableau : date, période, mode, résultat (tag + nombre de lignes), résumé d'import (masqué en écran étroit), « Réessayer » (échec, partiel), « Télécharger le JSON » (essai à blanc). Rafraîchissement toutes les 3 s tant qu'un envoi est en attente ou en cours | `GET /export-jobs?targetId=`, `POST /export-jobs/:id/retry`, `GET /export-jobs/:id/payload?download=1` |

Points positifs à conserver :

- secret en écriture seule côté serveur (`secretSet`, `secretHint`, jamais la valeur) ;
- envoi réel désactivé par défaut (`liveEnabled: false`) et confirmé par une boîte de dialogue ;
- états vide / chargement / erreur avec « Réessayer » (`States.tsx`) ;
- boutons de ligne avec nom accessible complet (`retryLabel`, `downloadPayloadLabel`), `caption` de tableau, tag d'état toujours accompagné d'un mot ;
- textes FR/EN déjà présents sous `adm.export.*`.

## 2. Routes disponibles côté serveur mais inexploitées par l'écran

| Route existante (`docs/api/integrations.md`) | Usage absent de la console |
|---|---|
| `POST /export-targets` | Créer une cible : aucun bouton, la cible doit exister en base |
| `PATCH /export-targets/:id` (`name`, `config.baseUrl`, `authType`, `username`, `periodType`, `dataSet`, `secret`, `schedule`, `enabled`, `exportableStates`, `projectId`) | Seuls `trigger` et `liveEnabled` sont modifiables |
| `POST /export-targets/:id/test` | Aucun bouton « Tester la connexion » |
| `GET/PUT /export-targets/:id/unit-mappings` | Aucune correspondance unités → orgUnits à l'écran |
| `targetOptions` (`categoryOptionCombo`, `attributeOptionCombo`) et `transform` (`scale`, `decimals`, `integer`) des correspondances | Non éditables (envoyés tels que lus) |
| `GET /export-jobs/:id` (`summary`, `excludedCount`, `attempts`, `maxAttempts`, `nextAttemptAt`, `payloadSha256`, `retryOf`, `scope`) | Aucun détail d'un envoi |
| `GET /export-jobs/:id/payload` (sans téléchargement) | Aucun aperçu lisible de la simulation |
| `POST /export-jobs` : `unitCodes`, `states`, `force` ; réponse `200 duplicateOf` | Non proposés ; le doublon n'est pas signalé |
| `GET /export-jobs` pour un non-administrateur titulaire de `export:run` | L'écran refuse l'accès à toute personne sans `connector:manage` |

## 3. Défauts d'ergonomie concrets

Classés par gravité (B = bloquant pour la démonstration, M = majeur, m = mineur).

| # | Gravité | Constat | Preuve (fichier) | Conséquence pour l'utilisateur |
|---|---|---|---|---|
| D1 | B | **Contrat client ≠ serveur.** Le client attend `secretLast4`, `periodLabel`, `importSummary` ; le serveur renvoie `secretSet` + `secretHint`, `scope.period.label`, `summary` (objet). **[à confirmer en exécution]** | `api.ts` l. 13, 26, 29 ; `service.ts` `targetView` l. 61-62, `jobView` l. 82, 88 | Le secret enregistré s'affiche « Aucun identifiant enregistré » ; colonne Période vide ; résumé d'import toujours « - » ; le nom accessible de « Réessayer » se termine par une période vide |
| D2 | B | Aucune création de cible ni saisie de l'URL, du type d'authentification, du compte ou du secret ; aucun test de connexion | `ExportPage.tsx` (aucun appel `POST /export-targets`, `/test`) | Impossible de brancher le labo DHIS2 depuis l'interface (MDH-04) |
| D3 | B | Pas de correspondance unités → orgUnits ni de `categoryOptionCombo` | idem, `MappingEditor` | Un essai à blanc ne peut être juste que si quelqu'un a renseigné la base hors interface |
| D4 | M | Case « Autoriser les envois réels » appliquée **au clic, sans confirmation** ; c'est la bascule qui ouvre la transmission vers une instance réelle (décision DG, `../TEAM.md` §Périmètre) | `ExportPage.tsx` l. 235 | Activation accidentelle possible ; aucune trace de motif |
| D5 | M | « Réessayer » sans confirmation. Le serveur recrée un envoi **du même mode** (réel si l'original était réel) avec `force: true`, et une réémission complète peut déclencher la suppression des valeurs retirées (`retractRemoved`) | `ExportPage.tsx` l. 157-160 ; `service.ts` `retryExportJob` l. 462-470 ; `integrations.md` « Withdrawn values » | Réémission réelle d'un simple clic ; le message « sans doublon » rassure à tort sur les suppressions |
| D6 | M | Changer le déclencheur pour « Planifié » envoie le PATCH sans planning : refus serveur `schedule_required`, affiché en toast générique | l. 228 ; `checkTrigger` | Erreur incompréhensible, aucun champ de planning |
| D7 | M | Un seul long panneau par cible (fiche, réglages, correspondances, lancement, journal) | `TargetCard` | Écran surchargé ; l'analyste doit faire défiler la configuration pour atteindre le journal |
| D8 | M | L'essai à blanc ne produit qu'un fichier JSON à télécharger : ni nombre de valeurs prêtes, ni exclusions par motif (`summary.excluded` : `no_mapping`, `unit_not_mapped`, `suppressed`, `target_conflict`…), ni `toRetract` | `Jobs` | Impossible de savoir, sans lire du JSON, si l'envoi réel serait correct |
| D9 | M | La période est saisie en texte libre + deux dates, sans lien avec le `periodType` de la cible ; la période DHIS2 produite (`2026W44`, `202611`) n'est pas montrée | l. 243-245 | Libellés incohérents dans le journal ; risque d'envoyer une période partielle |
| D10 | M | Accès refusé aux analystes et chefs de projet qui détiennent `export:run` alors que l'API les autorise (lancer, lire, réessayer) | `ExportPage` l. 277-280 | Le parcours « prévalidation » et le journal ne sont pas accessibles aux rôles prévus |
| D11 | M | Messages d'erreur serveur affichés bruts, en anglais (`job.error`, détail du test, ex. « DHIS2 rejected the request (409) ») | l. 155 | Non conforme règle 4 (FR/EN) ; pas d'action proposée |
| D12 | M | Correspondances : champs libres sans format attendu (UID DHIS2 = 11 caractères), sans liste des indicateurs, sans explication du bouton Enregistrer désactivé ; l'erreur `duplicate_mapping` arrive en toast | `MappingEditor` | Saisie à l'aveugle, conflits découverts tard |
| D13 | m | Journal sans filtre, sans pagination (50 envois max renvoyés), sans compteur de tentatives ni prochaine tentative pour `retry_wait` | `Jobs` ; `listJobs` limit 50 | Supervision difficile au-delà de quelques semaines |
| D14 | m | Sous 720 px, la colonne « Résumé d'import » est masquée sans substitut (pas de ligne extensible) | `hide-narrow` l. 137, 155 | Sur 360 px, le motif d'un échec est invisible |
| D15 | m | `refused` et `partial` n'ont aucune explication ; `partial` peut être réessayé sans voir ce qui a été importé | `JOB_TONE` | Décision de reprise prise à l'aveugle |
| D16 | m | Le doublon (`200` + `duplicateOf`) est annoncé « Essai à blanc lancé » comme un nouvel envoi | `run.onSuccess` | Confusion dans le journal |

## 4. Ce qui manque côté serveur (à créer par `workflow-reports`, pas par le frontend)

Détaillé par parcours dans `parcours.md` §6. Résumé : résultat de test structuré (version DHIS2, motif) et mémorisation du dernier test ; prévalidation des métadonnées DHIS2 (MDH-06) ; détail des exclusions par indicateur et unité ; filtres serveur du journal ; option de reprise sans suppression distante. Aucune de ces routes n'existe aujourd'hui.

## 5. Recommandation de structure

Remplacer la carte unique par : **liste des cibles** → **fiche d'une cible en quatre onglets** (Connexion, Correspondances, Prévalidation, Échanges), et un **assistant** pour la création. Détails, écrans et états : `parcours.md`.
