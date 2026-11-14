# MDP–DHIS2 — Scénarios de panne de l'export

- Auteur : agent `solution-architect` — base lue : `feature/mdh-passe-1`, commit `b1cf1b0` (14 nov. 2026)
- Méthode : **lecture du code**, aucun test exécuté (registre npm inaccessible dans la session). Chaque « comportement actuel » est une déduction du code cité, à confirmer par `integration-qa` sur `test/fake-dhis2.ts` puis sur le laboratoire (MDH-03, MDH-07).
- Références : `apps/worker/integrations/src/export/service.ts` (abrégé `service.ts`), `apps/worker/integrations/src/export/connectors/dhis2.ts` (abrégé `dhis2.ts`), `apps/worker/integrations/src/export/points.ts`, `packages/db/src/outbound.ts`, `apps/worker/src/index.ts`.
- Propriétaires (CLAUDE.md §7, TEAM.md) : **WR** = workflow-reports (`apps/worker/integrations`, routes `(integrations)`) ; **DC** = data-core (`packages/db`, `packages/shared`, migrations) ; **FE** = frontend (`features/admin/export`) ; **QA** = integration-qa (nouveaux tests DHIS2) ; **SAT** = Saturin (`deploy/`) ; **DG** = décision Direction CBC / OIM.

## Rappel du cycle d'une tâche

`queued` → (`running`) → `succeeded` | `partial` | `failed` | `dry_run` | `refused` | `retry_wait` → (`running`)… Les attentes de `retry_wait` sont 30 s, 2 min, 10 min, 30 min, 1 h (`service.ts:491`), 5 tentatives (`max_attempts`, migration 0061). Une tâche `running` depuis plus de 15 min est réclamée à nouveau (`service.ts:492`, `500-504`). Le registre `export_ledger` n'est écrit **qu'au succès** (ou au succès partiel de la rétractation) (`service.ts:563-571`).

## Tableau de synthèse

| # | Scénario | Écart | Gravité (proposée) | Propriétaire correctif |
|---|---|---|---|---|
| S1 | DHIS2 injoignable | Faible (pas d'alerte) | Moyenne | WR (+ SAT supervision) |
| S2 | 401 / 403 | Diagnostic confondu | Faible | WR |
| S3 | 409 / conflits | Détail peu exploitable | Moyenne | WR, FE |
| S4 | Import partiel | Trace du « sous-ensemble envoyé » absente | Moyenne | WR, DC |
| S5 | Délai dépassé après écriture DHIS2 | Acceptable si CREATE_AND_UPDATE | Faible | WR |
| S6 | Redirection | Conforme | — | — |
| S7 | Période fermée | Pas de préflight, pas de classification | Moyenne | WR (MDH-06) |
| S8 | orgUnit non affectée | Pas de préflight | Moyenne | WR (MDH-06) |
| S9 | Double déclenchement | Course possible | Faible à moyenne | DC, WR |
| S10 | Worker redémarré pendant un envoi | Délai 15 min, boucle possible | Moyenne | WR, SAT |
| S11 | Rétractation qui échoue | Pas de nouvelle tentative, DELETE actif par défaut | **Élevée** | WR, DG |
| S12 | Changement de mapping entre deux envois | Valeurs orphelines ou suppressions inattendues | **Élevée** | WR, FE, DG |

---

## S1 — DHIS2 injoignable (DNS, TCP, TLS, coupure réseau)

- **Comportement actuel**
  - Exception de `fetch` → `{ ok: false, retryable: true, error: "Network error: <nom>" }` (`dhis2.ts:168-171`). Seul le nom de l'erreur est conservé, jamais le message (pas de fuite de secret).
  - Si la garde sortante refuse (adresse privée, DNS échoué, schéma) → `OutboundRefusedError`, `retryable: false` (`dhis2.ts:169`, `outbound.ts:21`).
  - 5xx et 429 → `retryable: true` (`dhis2.ts:185-187`). `Retry-After` n'est pas lu.
  - Côté service : `retry_wait` avec attente croissante tant que `attempts < max_attempts`, puis `failed` « (attempts exhausted) » (`service.ts:681-683`).
- **Attendu** : même chose, plus (a) un signal d'exploitation quand une cible enchaîne les échecs, (b) respect de `Retry-After` pour 429/503, (c) DNS en échec classé transitoire et non définitif (un incident DNS n'est pas une erreur de configuration).
- **Écart** : pas de métrique ni d'alerte (voir HLD §5.6) ; `dns_failed` traité comme définitif ; `Retry-After` ignoré.
- **Propriétaire** : WR (classification, `Retry-After`) ; SAT / devops-sre (métrique `export_jobs` par statut, ADR-0015).

## S2 — 401 Unauthorized / 403 Forbidden

- **Comportement actuel** : `{ ok: false, retryable: false, error: "DHIS2 refused the credentials" }`, corps ignoré, `summary: { httpStatus }` (`dhis2.ts:182-184`) → `failed` sans nouvelle tentative (`service.ts:685-687`). Le test de connexion renvoie `HTTP 401/403` (`dhis2.ts:144`).
- **Attendu** : 401 = identifiants invalides ou expirés (jeton PAT expiré) ; 403 = compte valide mais **droit manquant** (autorité « import data values », partage du dataSet, orgUnit hors périmètre). Les deux ne doivent pas être réessayés, mais le message doit les distinguer et ne jamais exposer le corps s'il contient des informations de compte.
- **Écart** : message identique pour 401 et 403 ; la cause la plus probable en recette (403 de partage) est mal orientée.
- **Propriétaire** : WR (message), FE (libellé FR/EN), dhis2-specialist (liste des autorités minimales à demander, EXT-05).

## S3 — 409 Conflict / conflits d'import

- **Comportement actuel** : 409 ou `status: ERROR` → échec « N conflict(s) » ; conflits présents avec 200 → échec également ; statut ≠ `SUCCESS`/`OK` → échec (`dhis2.ts:87-92`). La liste brute des conflits est stockée dans `summary.conflicts` (`dhis2.ts:85`). Statut final `partial` si `imported + updated > 0`, sinon `failed` (`service.ts:685-687`). **Aucune** valeur n'est inscrite au registre, même celles importées.
- **Attendu** : succès strict conservé (règle DH-01, bonne pratique) ; conflits **normalisés** (UID concerné, type : période verrouillée, unité non affectée, élément inconnu, valeur invalide, COC invalide) et présentés dans la console sans PII (il n'y en a pas : agrégats) ; réessai manuel guidé.
- **Écart** : conflits non classés ; console incapable d'afficher le résumé (le client lit `importSummary`, champ que l'API ne renvoie pas : `features/admin/export/api.ts:29` vs `service.ts:75-101`).
- **Propriétaire** : WR (normalisation des conflits), FE (affichage, MDH-08), QA (cas 409 2.38+ absents de `test/fake-dhis2.ts`, qui répond toujours 200).

## S4 — Import partiel

- **Comportement actuel** : comme S3 ; ou compteurs incomplets (`imported+updated+ignored+deleted ≠ envoyées`) → échec « Import counts do not match » (`dhis2.ts:93-95`). Le registre n'étant pas mis à jour, l'envoi suivant renvoie **tout** le différentiel ; avec `CREATE_AND_UPDATE` cela reste sans doublon. La rétractation n'est pas tentée (elle ne suit qu'un envoi réussi, `service.ts:690`). La charge stockée (`payload`, `payload_sha256`) est la charge **complète** de la période, pas le sous-ensemble transmis (`service.ts:645`, `679`).
- **Attendu** : savoir exactement ce qui a été envoyé (empreinte de la charge transmise) et ce que DHIS2 a accepté ; décision explicite de l'opérateur avant un nouvel envoi.
- **Écart** : traçabilité incomplète du transmis (preuve faible pour une recette ou un litige).
- **Propriétaire** : WR (empreinte et nombre de la charge réellement envoyée dans le résumé et l'audit) ; DC si une colonne dédiée est retenue.

## S5 — Délai dépassé alors que DHIS2 a écrit

- **Comportement actuel** : `AbortSignal.timeout(timeoutSeconds)` (60 s par défaut, `dhis2.ts:22`, `165`) → erreur réseau → `retry_wait` (`dhis2.ts:170`). DHIS2 a pu terminer l'import. Au réessai, le même différentiel est renvoyé (registre inchangé). Avec `CREATE_AND_UPDATE` : valeurs déjà écrites comptées `ignored`/`updated`, compteurs complets → `succeeded`. Avec `importStrategy: CREATE` : valeurs existantes ignorées, compteurs complets → `succeeded` aussi. Avec `UPDATE` : comportement identique si les valeurs existent.
- **Risque résiduel** : DHIS2 peut encore traiter la première requête quand la seconde arrive (import synchrone poursuivi côté serveur après l'abandon du client) ; grosse charge envoyée en une seule requête (`async=false`) → délais répétés et 5 tentatives consommées.
- **Attendu** : idempotence conservée ; pour les gros volumes, découpage ou import asynchrone DHIS2 (`async=true` + suivi de tâche) à décider après MDH-10.
- **Écart** : faible fonctionnellement ; dimensionnement inconnu (EXT-11).
- **Propriétaire** : WR ; performance-engineer (mesure) ; ADR à écrire si l'asynchrone est retenu.

## S6 — Redirection (3xx)

- **Comportement actuel** : la garde sortante refuse toute redirection (`outbound.ts:224-249`, `redirect: "manual"`) → `OutboundRefusedError` → échec non réessayé (`dhis2.ts:169`) ; contrôle redondant `dhis2.ts:172-175`. Le secret n'est jamais renvoyé à l'hôte cible de la redirection.
- **Attendu** : identique (ADR-0022).
- **Écart** : aucun. Point de diagnostic : une instance qui redirige les requêtes non authentifiées vers la page de connexion donnera « redirect » au lieu de 401 (hypothèse à vérifier en laboratoire).
- **Propriétaire** : — (documentation runbook par documentation-trainer).

## S7 — Période fermée (dataSet verrouillé, période future non ouverte, approbation)

- **Comportement actuel** : aucune vérification préalable ; DHIS2 répond par des conflits → S3 (`failed`/`partial`, pas de réessai automatique). L'essai à blanc ne le détecte pas (hors ligne, `service.ts:656-662`). De plus la console crée des périodes `type: "custom"` et `formatPeriodId` dérive l'identifiant DHIS2 du **début** de la période (`periods.ts:23-42`) : une période saisie à cheval sur deux semaines/mois produit silencieusement un identifiant qui ne couvre pas les données.
- **Attendu** : préflight (MDH-06) : (1) hors ligne — bornes de période alignées sur `periodType` ; (2) en ligne, si autorisé — période ouverte pour le dataSet, approbation, verrouillage (`dryRun=true` DHIS2). Message clair « période fermée côté DHIS2 ».
- **Écart** : pas de contrôle d'alignement ; pas de préflight en ligne.
- **Propriétaire** : WR (préflight, ADR-P02) ; DC (règle zod d'alignement dans `packages/shared` si retenue) ; dhis2-specialist (règles de verrouillage à obtenir, EXT-06/07).

## S8 — orgUnit non affectée au dataSet (ou inconnue)

- **Comportement actuel** : côté MDP, une unité sans correspondance est **exclue** et comptée (`unit_not_mapped`, `points.ts:186-190`) — rien n'est deviné. Une orgUnit mappée mais non affectée au dataSet (ou hors du périmètre du compte) produit un conflit DHIS2 → S3. Le format de l'UID n'est pas contrôlé (`exportMappingSchema` : texte libre ≤ 200).
- **Attendu** : préflight hors ligne (format UID `^[A-Za-z][A-Za-z0-9]{10}$`) et en ligne (lecture `GET /api/dataSets/{uid}?fields=organisationUnits[id]`, `GET /api/dataElements`), sans écriture.
- **Écart** : pas de validation de format ; pas de contrôle d'affectation.
- **Propriétaire** : WR (préflight), DC (format UID dans `packages/shared`), dhis2-specialist (catalogue des métadonnées, MDH-02).

## S9 — Double déclenchement

- **Comportement actuel**
  - Manuel : contrôle « tâche identique en vol » par `SELECT` puis `INSERT` sans verrou ; index `export_jobs_idem_idx` non unique (`service.ts:419-426`, migration `0061_…up.sql:83`). Deux clics simultanés (ou deux onglets) peuvent créer deux tâches.
  - *Réessayer* force `force: true`, ce qui contourne le contrôle (`service.ts:462-471`) : deux clics → deux renvois complets.
  - Planifié : protégé par compare-and-set (`service.ts:765-772`).
  - Deux workers : `SKIP LOCKED` empêche qu'une même tâche soit prise deux fois (`service.ts:508`), mais deux tâches jumelles peuvent tourner en parallèle.
- **Conséquence** : avec `CREATE_AND_UPDATE`, pas de doublon côté DHIS2 ; double charge réseau, double audit, deux rétractations (la seconde comptée `ignored`).
- **Attendu** : au plus une tâche active par (cible, projet, période) ; *Réessayer* refusé si une tâche de même clé est en vol.
- **Écart** : course possible.
- **Propriétaire** : DC (index unique partiel `WHERE status IN ('queued','running','retry_wait')`, migration additive 0070+, expand/contract) ; WR (traitement du 23505 → `duplicateOf`, contrôle dans `retryExportJob`) ; FE (bouton désactivé pendant la requête, déjà partiellement fait via `isPending`).

## S10 — Worker redémarré pendant un envoi

- **Comportement actuel**
  - `SIGTERM` → `integrations.stop()` attend la boucle en cours (`apps/worker/src/index.ts:131-139`, `worker.ts:78-82`). Aucun `stop_grace_period` n'est défini pour le service `worker` dans `deploy/docker-compose.prod.yml` : Docker tue le processus après 10 s par défaut, alors qu'un envoi peut durer jusqu'à `timeoutSeconds` (60 s par défaut, 300 s max) **plus** la rétractation.
  - La tâche reste `running`, puis est réclamée après 15 min (`service.ts:500-504`). DHIS2 a pu écrire ; le renvoi est idempotent (S5).
  - Si le crash vient de la tâche elle-même (mémoire, `WORKER_MEM_LIMIT` 256 Mo par défaut), elle est reprise toutes les 15 min **sans limite** : la reprise incrémente `attempts` sans le comparer à `max_attempts` (`service.ts:510-514`).
  - Si le crash survient après la réponse DHIS2 mais avant `finish` (transaction unique, `service.ts:545-592`), registre et audit ne sont pas écrits : le renvoi suivant est idempotent.
- **Attendu** : arrêt propre plus long que le délai d'envoi ; reprise bornée (`attempts >= max_attempts` → `failed` « abandoned ») ; signal d'exploitation.
- **Écart** : reprise non bornée ; délai d'arrêt court ; 15 min aveugles pour l'opérateur (statut `running`).
- **Propriétaire** : WR (borne dans `claimJob`) ; SAT (`stop_grace_period` ≥ 2 × `timeoutSeconds`, dans `deploy/`, sur PR revue par Saturin) ; devops-sre (alerte « tâche running > N min »).

## S11 — Rétractation (DELETE) qui échoue

- **Comportement actuel**
  - La rétractation est **activée par défaut** (`retractRemoved: true`, `dhis2.ts:27`) et part automatiquement après un envoi réussi d'une période complète (sans filtre d'unités) (`service.ts:650-654`, `690`). L'essai à blanc annonce seulement un **nombre** (`toRetract`, `service.ts:660`), pas la liste.
  - En cas d'échec : statut `partial` (si des valeurs ont été envoyées) ou `failed` ; valeurs envoyées inscrites au registre, valeurs obsolètes gardées pour la prochaine exportation complète (`service.ts:707-712`). Le drapeau `retryable` de la réponse est **ignoré** : un 503 transitoire sur le DELETE n'est pas réessayé automatiquement.
  - Si l'envoi principal n'a rien à transmettre mais qu'il y a des obsolètes, seul le DELETE part (`service.ts:676-678`).
- **Attendu** : aucune suppression distante sans décision explicite (TEAM.md « Réservé : activation des suppressions distantes » ; DECISIONS.md EXT-08 « futur labo réglé sans suppressions automatiques »). Quand elle est autorisée : liste nominative présentée, confirmation, nouvelle tentative pour les erreurs transitoires, audit dédié (`export.retract.*`) avec l'empreinte de la charge DELETE.
- **Écart** : défaut contraire à la gouvernance du programme ; pas de réessai ; pas d'audit distinct ; statut `partial` ambigu (envoi réussi, suppression ratée).
- **Propriétaire** : **DG** (politique EXT-08) ; WR (défaut `false`, confirmation, réessai, audit) ; DC (si le défaut est porté par une migration de données des cibles existantes) ; FE (liste et confirmation). Voir ADR-P01.

## S12 — Changement de mapping entre deux envois

Le registre est indexé par `element|orgUnit|period|options` (`points.ts:193`). `staleLedgerPoints` ne rétracte que les clés dont **l'élément et les options sont encore mappés** (`service.ts:721-751`).

| Changement | Comportement actuel | Risque |
|---|---|---|
| dataElement A → B pour un indicateur | Valeurs sur A **non rétractées** (A n'est plus mappé) ; valeurs envoyées sur B | Valeurs orphelines sur A dans DHIS2, double comptage possible si A et B coexistent dans un tableau DHIS2 |
| categoryOptionCombo modifié | Idem (les options font partie de la clé) | Orphelines sur l'ancien COC |
| orgUnit U1 → U2 (table `export_unit_mappings` ou `admin_units.dhis2_org_unit_id`) | Élément toujours mappé → anciennes valeurs sur U1 **supprimées** par DELETE au prochain export complet, valeurs envoyées sur U2 | Suppression nationale déclenchée par une simple correction de référentiel, sans confirmation |
| Transformation (`scale`, `decimals`, `integer`) | Nouvelle valeur ≠ empreinte → renvoi en mise à jour | Conforme |
| Mapping désactivé (`enabled: false`) | Ni envoi ni rétractation | Conforme à l'intention (« un mapping retiré ne supprime pas l'historique ») mais invisible |
| `periodType` de la cible modifié | Nouveaux identifiants de période ; les anciennes clés ne correspondent plus à `periodId` → jamais rétractées | Orphelines sur les anciennes périodes |
| Cible « tous projets » partagée par deux projets | Registre sans projet : le second projet compare ses empreintes à celles du premier ; écrasement mutuel côté DHIS2 si mêmes clés | Valeurs d'un projet remplacées par celles d'un autre |

- **Attendu** : un changement de mapping est un **événement de configuration** dont l'impact distant est calculé et montré avant tout envoi (préflight : « N valeurs deviendront orphelines sur A ; M valeurs seraient supprimées sur U1 ») ; aucune suppression liée à un changement de référentiel sans confirmation ; registre qualifié par projet.
- **Écart** : impact invisible ; suppressions implicites ; collisions inter-projets non détectées.
- **Propriétaire** : WR (calcul d'impact, préflight) ; FE (écran de confirmation, MDH-05) ; DC (colonne `project_id` additive dans `export_ledger`, ou interdiction des cibles `project_id NULL` pour `kind = dhis2`) ; DG (règle de correction/suppression, EXT-08).

## Tests à demander à integration-qa (sans réécrire les tests existants)

1. `FakeDhis2` : mode réponse **409** avec enveloppe WebMessage (2.38+), conflits « period locked » et « orgUnit not assigned ».
2. Délai dépassé après écriture (le faux applique puis ne répond pas) → réessai idempotent.
3. Rétractation en 503 → statut et registre attendus.
4. Deux `POST /export-jobs` concurrents → une seule tâche (après correctif DC/WR).
5. Tâche `running` périmée réclamée plus de `max_attempts` fois → `failed` (après correctif).
6. Changement d'orgUnit puis export complet → aucune suppression sans confirmation (après ADR-P01).

Ces tests sont **à écrire** ; aucun n'a été exécuté dans cette mission.
