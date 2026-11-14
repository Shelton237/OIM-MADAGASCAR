# Audit du connecteur DHIS2 existant (MDH-02)

**Auteur :** agent `dhis2-specialist` · **Date :** 14 novembre 2026 · **Branche lue :** `feature/mdh-passe-1` (aucun commit produit par cet audit).
**Nature :** lecture du code tel qu'il est écrit, comparée à la documentation officielle DHIS2. **Aucun test n'a été exécuté** (registre npm inaccessible dans la session) ; aucune instance DHIS2 réelle ou de laboratoire n'a été appelée. Les constats « à vérifier en laboratoire » relèvent de MDH-03 / MDH-07.

Fichiers lus : `apps/worker/integrations/src/export/connectors/{dhis2,types,registry}.ts`, `src/export/{periods,points,service}.ts`, `test/{fake-dhis2,export.test,demo-dhis2-feed.test}.ts`, `packages/shared/src/integrations.ts` (schémas d'export), `packages/db/migrations/0061_integrations_export.up.sql`, `0020_geography.up.sql` (colonne `dhis2_org_unit_id`), routes `apps/web/app/api/(integrations)/integrations/export-*`, `docs/api/integrations.md`, `docs/runbooks/dhis2.md`.

Propriétaires des correctifs (TEAM.md, consignes du dépôt §7) : **workflow-reports** pour `apps/worker/integrations` et les routes `(integrations)` ; **data-core** pour `packages/shared` (schémas zod) et `packages/db` (migrations). Cet audit ne modifie aucun code.

## Synthèse par gravité

| Gravité | ID | Écart | Propriétaire |
|---|---|---|---|
| Haute | AUD-01 | `retractRemoved` vaut `true` par défaut : une cible nouvellement créée supprime des valeurs dans DHIS2 (`importStrategy=DELETE`) sans opt-in. Contraire à la consigne du programme (false par défaut tant que EXT-08 n'est pas décidé). | workflow-reports |
| Haute | AUD-02 | Aucun contrôle d'alignement entre la période de la plateforme et le `periodType` DHIS2 : une semaine est envoyée sous l'identifiant du mois, un mois sous celui de la semaine de son premier jour. Le `periodType` de la planification et celui du connecteur sont indépendants. | data-core (schéma) + workflow-reports |
| Haute | AUD-03 | Le registre `export_ledger` n'est pas lié à l'instance (origine de `baseUrl`) : après passage de l'URL de test à l'URL nationale, les valeurs inchangées sont **sautées** et la tâche est « réussie » avec 0 valeur envoyée. | data-core (colonne) + workflow-reports |
| Haute | AUD-04 | Cible « tous projets » (`projectId` null) : deux projets peuvent écrire sur le même point DHIS2 sans détection de collision ; le registre fait alors du ping-pong. | workflow-reports |
| Moyenne | AUD-05 | Aucune validation du format UID DHIS2 (11 caractères, première lettre) pour dataElement, orgUnit, COC, AOC, dataSet. DHIS2 2.40 rejette les UID invalides. | data-core |
| Moyenne | AUD-06 | `targetOptions` accepte des clés libres : une clé inconnue est ignorée dans la charge mais entre dans la clé de collision (doublon non détecté). | data-core |
| Moyenne | AUD-07 | Pas d'essai à blanc **distant** : `dryRun` est toujours `false` à l'envoi ; l'essai à blanc MDP n'appelle jamais DHIS2. | workflow-reports |
| Moyenne | AUD-08 | `dataSet` transmis en paramètre de requête ; la documentation le décrit pour l'import CSV, l'en-tête JSON porte `dataSet` dans le corps. Effet réel à vérifier. | workflow-reports |
| Moyenne | AUD-09 | Les valeurs `ignored` comptent comme « prises en compte » et sont inscrites au registre, même pour une clé jamais envoyée. | workflow-reports |
| Moyenne | AUD-10 | Pas de découpage des envois ; délai max 300 s, puis nouvel essai ; `importStrategy` `CREATE` ou `UPDATE` autorisés rendent un nouvel essai non idempotent. | workflow-reports (code) + data-core si schéma partagé |
| Moyenne | AUD-11 | Le test de connexion (`/api/system/info`) ne prouve ni les droits d'écriture ni l'accès au jeu de données ; la version lue n'est pas conservée. | workflow-reports |
| Moyenne | AUD-12 | `FakeDhis2` répond toujours HTTP 200, même en conflit (DHIS2 ≥ 2.38 répond 409 en erreur) et ne simule ni verrouillage de période, ni affectation au dataSet, ni COC invalide : les tests sont optimistes. | integration-qa (nouveaux tests) / workflow-reports |
| Basse | AUD-13 | `authType: basic` sans `username` accepté : en-tête `Basic base64(":secret")`. | workflow-reports |
| Basse | AUD-14 | Une redirection vers la page de connexion (session expirée, mauvaise URL) est présentée comme « configurez l'URL finale ». | workflow-reports |
| Basse | AUD-15 | Registre orphelin : `last_job_id ON DELETE SET NULL` ; une entrée orpheline sert encore au saut des valeurs mais n'est plus jamais rétractée. | data-core / workflow-reports |
| Basse | AUD-16 | Pas de contrôle du type de valeur (entier positif, pourcentage…) ni du format numérique (`String(number)` peut produire une notation exponentielle). | workflow-reports |
| Basse | AUD-17 | Deux tâches de portées différentes (filtre d'unités / complète) sur une même cible peuvent s'exécuter en parallèle et se croiser dans le registre. | workflow-reports |
| Basse | AUD-18 | Types de période limités (`daily`, `weekly` ISO lundi, `monthly`, `quarterly`, `yearly`) ; commentaire `2026W02` contradictoire avec la sortie `2026W2`. | workflow-reports |

## Constats détaillés

### 1. Authentification (basic / jeton)

- **Constat** : `dhis2.ts:16` (`authType: basic|token`), `dhis2.ts:40-44` : `token` → `Authorization: ApiToken <secret>` ; `basic` → `Basic base64(username:secret)` ; sans secret, aucun en-tête. `username` est optionnel quel que soit `authType` (`dhis2.ts:17`). Le secret est chiffré (AES-256-GCM) et lié à l'origine de l'URL (`service.ts:216-226`, `422 credentials_required`).
- **Conformité** : le format `Authorization: ApiToken …` est celui documenté pour les jetons d'accès personnels ; les jetons sont actifs par défaut à partir de 2.38 (avant, `enable.api_token.authentication` dans `dhis.conf`) et **héritent de tous les droits de l'utilisateur** — la documentation recommande un utilisateur dédié aux rôles limités. Source : [Personal access tokens (2.40)](https://docs.dhis2.org/en/use/user-guides/dhis-core-version-240/working-with-your-account/personal-access-tokens.html).
- **Écart** : AUD-13 (basic sans username) ; aucune vérification de l'expiration du jeton ni des restrictions IP/méthodes possibles côté DHIS2 (une restriction « méthodes : GET » ferait échouer l'import en 401/403 non réessayé, correctement).
- **Recommandation** : rendre `username` obligatoire si `authType = basic` (raffinement zod du schéma du connecteur) ; documenter au runbook que le compte d'import doit être dédié, avec jeton à échéance et méthodes `GET`+`POST` (et `DELETE` inutile : la rétractation passe par `POST importStrategy=DELETE`). **Propriétaire** : workflow-reports.

### 2. Délai (timeout)

- **Constat** : `timeoutSeconds` 5–300, défaut 60 (`dhis2.ts:22`) ; `AbortSignal.timeout` (`dhis2.ts:137`, `:165`). Une `TimeoutError` est traitée comme erreur réseau **réessayable** (`dhis2.ts:168-171`), avec reprise 30 s → 1 h, 5 tentatives (`service.ts:491`, `:681-683`). Aucun découpage : toute la période part en un seul `POST` (`service.ts:679`).
- **Conformité** : l'import synchrone est le mode de lecture du résumé ; la documentation présente `async=true` comme adapté aux « très gros imports » avec un surcoût, et le statut se lit alors via les tâches système. Source : [Data — API 2.40](https://docs.dhis2.org/cs/develop/using-the-api/dhis-core-version-240/data.html).
- **Écart** : AUD-10. Après un délai dépassé, DHIS2 a pu terminer l'import ; le nouvel essai est sans effet de bord **seulement** avec `CREATE_AND_UPDATE` (valeurs identiques ignorées). `CREATE` produirait des conflits sur les clés déjà créées, `UPDATE` des valeurs ignorées pour les clés absentes (`dhis2.ts:18` les autorise).
- **Recommandation** : (a) restreindre `importStrategy` à `CREATE_AND_UPDATE` tant qu'aucun besoin contraire n'est décidé ; (b) découper la charge en lots configurables (ex. 1 000 valeurs) avec résumé agrégé ; (c) journaliser explicitement « délai dépassé, résultat inconnu côté DHIS2 ». **Propriétaire** : workflow-reports.

### 3. Redirections

- **Constat** : `redirect: "manual"` (`dhis2.ts:138`, `:166`) ; toute réponse 3xx échoue sans nouvel essai (`dhis2.ts:140-143`, `:172-175`), message `redirectError` (`dhis2.ts:47-49`). Le `fetch` par défaut vérifie la résolution DNS et refuse les adresses privées (`service.ts:47`, ADR-0022).
- **Conformité** : choix de sécurité correct (les identifiants ne suivent jamais une redirection).
- **Écart** : AUD-14 — DHIS2 non authentifié peut rediriger vers sa page de connexion ; le message invite à tort à changer l'URL.
- **Recommandation** : si l'en-tête `Location` contient un chemin de connexion (`login`, `dhis-web-commons/security`), message « identifiants refusés ou session requise ». **Propriétaire** : workflow-reports.

### 4. Essai à blanc (`dryRun`)

- **Constat** : `postDataValues` envoie `dryRun=${ctx.dryRun}` (`dhis2.ts:157`), mais `executeJob` construit toujours `dryRun: false` (`service.ts:672`) ; le mode MDP `dry_run` s'arrête avant tout appel réseau (`service.ts:656-662`), ce que vérifie `demo-dhis2-feed.test.ts` (fetch qui lève une erreur).
- **Conformité** : `dryRun=true` est un paramètre documenté (« enregistrer les changements ou seulement renvoyer le résumé d'import », source ci-dessus).
- **Écart** : AUD-07 — aucun moyen de faire valider par DHIS2 lui-même les UID, l'affectation des unités, les périodes verrouillées et les droits, sans écrire. C'est pourtant le contrôle le plus fiable des droits d'import (voir `preflight.md`, P-ON-12).
- **Recommandation** : ajouter un mode `remote_dry_run` (POST avec `dryRun=true`, jamais inscrit au registre, résultat stocké comme un résumé), soumis à `enabled` mais **pas** à `liveEnabled`, et limité aux cibles marquées laboratoire tant que la DG n'a pas autorisé un contact avec une instance nationale. **Propriétaire** : workflow-reports (+ data-core si la contrainte `export_jobs_mode_chk` doit accepter une nouvelle valeur : migration additive).

### 5. Lecture du résumé d'import

- **Constat** : `parseImportSummary` (`dhis2.ts:63-73`) lit l'enveloppe 2.38+ (`response.importCount`, `response.conflicts`) ou le résumé plat ; `interpretImport` (`dhis2.ts:83-97`) : succès seulement si statut `SUCCESS`/`OK`, aucun conflit **et** `imported+updated+ignored+deleted = envoyées`. 409 et `ERROR` → échec ; ≥ 400 → échec non réessayé ; 401/403 → échec non réessayé (`dhis2.ts:182-184`) ; 429/5xx → réessai (`dhis2.ts:185-187`). Conflits stockés bruts sur la tâche (`service.ts:680`).
- **Conformité** : les notes de version 2.38 indiquent que l'ancien objet racine devient le membre `response` et qu'en cas d'erreur la réponse est `409 Conflict` (appels synchrones uniquement ; `async=false` est bien envoyé, `dhis2.ts:157`). Source : [Upgrade notes 2.38](https://docs.dhis2.org/ar/implement/software-release-information/dhis2-core-releases/dhis-core-version-238/upgrade-notes.html). Conforme.
- **Écart** : AUD-09 — `ignored` est accepté comme « pris en compte ». DHIS2 ignore une valeur identique à celle stockée (comportement confirmé par la communauté pour 2.38–2.40 : [Datavaluesets import behaviour](https://community.dhis2.org/t/datavaluesets-import-behaviour/58393)), mais aussi une valeur qui « référence un élément, une période, une unité ou un jeu de données inexistant » (documentation 2.40). Si DHIS2 ne remonte pas de conflit pour un tel cas, la valeur est inscrite au registre comme transmise. Le statut HTTP d'un résumé `WARNING` (200 ou 409) n'est pas documenté dans les pages consultées : le code traite les deux.
- **Recommandation** : exposer `ignored` séparément dans le résumé utilisateur ; ne pas inscrire au registre une clé **jamais envoyée auparavant** et comptée ignorée (ou marquer la tâche « Partiel » avec motif « valeurs ignorées sans conflit ») ; garder la lecture stricte. **Propriétaire** : workflow-reports.

### 6. Type de période (`periodType`)

- **Constat** : `formatPeriodId` (`periods.ts:23-42`) ne lit que la **date de début** de la période ; le type de la cible l'emporte (`periods.ts:24`). Aucune vérification que `start`/`end` couvrent exactement une période de ce type. Les tests l'actent : une semaine envoyée à une cible mensuelle devient `202601` (`export.test.ts:437`), le mois de mars envoyé à une cible hebdomadaire devient `2026W9` (`demo-dhis2-feed.test.ts:87`). Le `periodType` de la planification (`packages/shared/src/integrations.ts`, `exportScheduleSchema`) est indépendant de `config.periodType` (`service.ts:776` vs `:632`). Format hebdomadaire `2026W2` sans zéro (`periods.ts:31`) ; le commentaire `periods.ts:20` annonce `2026W02`.
- **Conformité** : identifiants `yyyyMMdd`, `yyyyWn`, `yyyyMM`, `yyyyQn`, `yyyy` conformes aux formats DHIS2 ; semaines ISO commençant le lundi (`periods.ts:11-17`) conformes au type `Weekly`. Le calendrier de l'instance (ISO supposé) n'est pas vérifié.
- **Écart** : AUD-02 (haute) — une valeur hebdomadaire écrite sous un identifiant mensuel écrase, semaine après semaine, la même valeur mensuelle ; aucune erreur n'est levée. AUD-18 (basse) — `WeeklyWednesday`, `BiWeekly`, `SixMonthly`, années financières non pris en charge.
- **Recommandation** : refuser (422 `period_mismatch_target`) toute tâche dont `[start, end]` ne correspond pas exactement à une période du `periodType` de la cible ; refuser une planification dont `schedule.periodType ≠ config.periodType` ; corriger le commentaire. Contrôle à intégrer au préflight hors ligne (P-OFF-06/07). **Propriétaires** : data-core (raffinement des schémas partagés), workflow-reports (contrôle à la création et à l'exécution).

### 7. Rétractation (`DELETE`) et `retractRemoved`

- **Constat** : `retractRemoved: z.boolean().default(true)` (`dhis2.ts:27`). Lors d'un export complet (sans `unitCodes`), les clés du registre absentes de l'export courant, pour des éléments encore mis en correspondance, sont supprimées par `POST /api/dataValueSets?importStrategy=DELETE` après l'envoi des valeurs (`service.ts:648-654`, `:690`, `:695-715`, `dhis2.ts:123-131`). L'essai à blanc en annonce le nombre (`toRetract`, `service.ts:660`) sans demander de confirmation. Le test « DH-03 » (`export.test.ts:346-384`) valide ce comportement par défaut.
- **Conformité** : `DELETE` est une stratégie d'import documentée ; dans 2.40 une valeur supprimée est marquée `deleted: true` (suppression logique) et reste lisible avec `includeDeleted=true` (documentation 2.40 citée plus haut). Techniquement conforme.
- **Écart** : AUD-01 (haute). **La valeur par défaut est `true` alors que le programme exige `false` par défaut pour toute cible de test ou nationale tant que EXT-08 (politique de modification/suppression) n'est pas décidé** (`DECISIONS.md`, `TEAM.md` « activation des suppressions distantes » réservée). Une cible créée sans préciser le champ — cas du test de démonstration `demo-dhis2-feed.test.ts:112-120` et de l'écran d'administration — supprimera des valeurs dès qu'un lot est rouvert ou qu'une cellule devient masquée. Les cibles déjà enregistrées sans le champ héritent aussi de `true` à la relecture du schéma (`service.ts:599`).
- **Recommandation** : (1) défaut `false` dans le schéma ; (2) exiger un choix explicite `retractRemoved` à la création d'une cible DHIS2, journalisé dans l'audit ; (3) n'autoriser `true` qu'avec une référence de décision EXT-08 renseignée (champ texte libre) ; (4) bloquer un envoi réel comportant `toRetract > 0` tant que l'essai à blanc correspondant n'a pas été confirmé ; (5) adapter le test DH-03 pour poser `retractRemoved: true` explicitement. Attention à la compatibilité : changer le défaut modifie le comportement des cibles existantes sans champ — le signaler dans le CHANGELOG et la PR. **Propriétaire** : workflow-reports.

### 8. Idempotence et registre (`export_ledger`)

- **Constat** : clé d'idempotence = cible, projet, période, unités, états, mode (`service.ts:384-395`) ; seule une tâche identique **en cours** est dédoublonnée (`service.ts:420-426`). Le registre (`0061_integrations_export.up.sql:86-93`, PK `(target_id, point_key)`, `point_key = element|unit|period|options`) fait sauter les valeurs inchangées (`service.ts:664-670`) ; il n'est mis à jour qu'en cas de succès complet (`service.ts:689-691`) ; `force: true` renvoie tout (nouvel essai : `service.ts:469`). La re-soumission d'une même clé en `CREATE_AND_UPDATE` est une mise à jour côté DHIS2 (R-DH-4).
- **Conformité** : conforme au comportement DHIS2 (clé élément/unité/période/COC/AOC ; valeur identique ignorée).
- **Écarts** : AUD-03 (haute) — le registre ignore l'instance : `updateTarget` (`service.ts:216-226`) change d'origine sans vider ni versionner le registre ; AUD-04 (haute) — le registre est par cible, sans projet, alors qu'une cible `projectId = null` sert tous les projets actifs du pays (`service.ts:773`) ; AUD-15 et AUD-17 (basses).
- **Recommandation** : ajouter au registre l'origine (ou une empreinte de l'instance) et le projet, et ne comparer qu'à l'instance courante ; tant que ce n'est pas fait, purger le registre de la cible à tout changement d'origine (écriture auditée). Interdire `projectId = null` pour une cible DHIS2, ou détecter les collisions inter-projets avant envoi. Verrou applicatif (ou `SKIP LOCKED` par cible) pour sérialiser les tâches d'une même cible. **Propriétaires** : data-core (migration additive : colonnes nullables `origin`, `project_id`), workflow-reports (logique).

### 9. Collisions

- **Constat** : deux correspondances actives ne peuvent partager élément + options (`service.ts:278-281`) ; deux unités ne peuvent partager une unité cible dans `export_unit_mappings` (`service.ts:326-328`) ; à la construction, deux valeurs tombant sur le même point (ex. deux unités avec le même `dhis2_org_unit_id`) sont exclues toutes deux, motif `target_conflict` (`points.ts:232-243`). `admin_units.dhis2_org_unit_id` est unique par pays (`0020_geography.up.sql:42`).
- **Conformité** : conforme et prudent (aucune valeur n'écrase l'autre).
- **Écarts** : AUD-04 (inter-projets) ; AUD-06 — `targetOptions` est `record<string,string>` libre (`packages/shared/src/integrations.ts`, `exportMappingSchema`) : `{categoryOptionCombo: X}` et `{categoryOptionCombo: X, note: "a"}` passent le contrôle de doublon, alors que `toDataValue` (`dhis2.ts:99-108`) n'envoie que COC/AOC : collision réelle dans DHIS2 non détectée (et non exclue, car `pointKey` diffère, `points.ts:220`). Inter-cibles (deux cibles vers la même instance) : non détecté.
- **Recommandation** : schéma strict `{ categoryOptionCombo?: uid, attributeOptionCombo?: uid }` pour le connecteur DHIS2 ; contrôle d'unicité inter-cibles par origine en avertissement. **Propriétaires** : data-core (schéma), workflow-reports (contrôle).

### 10. Conflits DHIS2

- **Constat** : tout conflit → tâche `partial` (si `imported+updated > 0`) ou `failed`, sans nouvel essai automatique (`service.ts:685-687`) ; rien n'est inscrit au registre ; « Réessayer » relance tout (`force`). Conflits conservés bruts dans `summary.conflicts`.
- **Conformité** : conforme ; la forme d'un conflit (`object`, `value`, et selon les versions `errorCode`, `property`, `indexes`) **n'a pas pu être confirmée dans les pages consultées** : à relever en laboratoire (MDH-03) pour 2.39, 2.40, 2.41.
- **Écart** : pas de classement des conflits (UID inconnu, unité non affectée, période verrouillée, valeur invalide) ni de message FR lisible ; DHIS2 ≥ 2.40 rejette en outre les UID mal formés (« Invalid UID for property DataElement », [community.dhis2.org](https://community.dhis2.org/t/error-when-importing-data-into-version-2-40-2-snapshot/56356)).
- **Recommandation** : table de correspondance `errorCode` → message FR/EN et action (voir `contrat-import.md` §6), alimentée par les réponses réellement observées en laboratoire. **Propriétaire** : workflow-reports (+ frontend pour l'affichage).

### 11. Test de connexion

- **Constat** : `GET /api/system/info`, version affichée (`dhis2.ts:133-151`), non conservée ; audit `export_target.test` avec `ok` seul (`service.ts:359-369`).
- **Écart** : AUD-11 — la réussite prouve seulement que l'URL répond et que l'authentification passe. **Elle ne prouve aucun droit d'écriture** (partage « données : écriture » du jeu de données, unités de saisie de l'utilisateur).
- **Recommandation** : conserver la version et le calendrier lus ; ajouter le préflight en ligne (`preflight.md`), qui lit `/api/me` et l'accès au dataSet, et ne jamais libeller le test « droits vérifiés ». **Propriétaire** : workflow-reports.

### 12. Doublure de test `FakeDhis2`

- **Constat** : `fake-dhis2.ts:63-64` : réponse toujours HTTP 200, statut `WARNING` en cas de conflit ; seuls contrôles : unité connue (`:39-43`), valeur identique ignorée (`:55`) ; version annoncée `2.41.1` (`:32`).
- **Écart** : AUD-12 — ne reproduit ni 409 en erreur (2.38+), ni enveloppe < 2.38, ni période verrouillée, ni unité non affectée au dataSet, ni COC hors catCombo, ni UID invalide, ni redirection vers la connexion. Un succès sur `FakeDhis2` n'est pas une preuve d'interopérabilité (TEAM.md, DoD).
- **Recommandation** : étendre la doublure (scénarios paramétrables par version) dans de **nouveaux** fichiers de test confiés à `integration-qa`, sans réécrire les existants ; confronter chaque scénario à une réponse capturée sur le laboratoire. **Propriétaire** : integration-qa (tests), workflow-reports (relecture).

### 13. Valeurs

- **Constat** : `String(p.value)` (`dhis2.ts:116`), transformation `scale/decimals/integer` (`points.ts:154-162`) ; valeurs non finies exclues (`points.ts:209-212`).
- **Écart** : AUD-16 — aucune cohérence avec le `valueType` DHIS2 (ex. `INTEGER_POSITIVE` reçoit 0 ou un négatif, `PERCENTAGE` > 100) ; notation exponentielle possible pour |v| ≥ 1e21 ou < 1e-6. Les zéros d'un élément sans `zeroIsSignificant` ne sont pas stockés par DHIS2 (à confirmer en laboratoire), ce qui interagit avec AUD-09.
- **Recommandation** : formatage décimal explicite ; contrôle de type au préflight en ligne (P-ON-03). **Propriétaire** : workflow-reports.

## Points conformes à conserver

Lecture stricte du résumé (DH-01), exclusion des petits effectifs avant tout envoi (`points.ts:187-194`), double contrôle des états exportables (création et exécution), `liveEnabled` faux par défaut et vérifié deux fois (`service.ts:410`, `:602`), secret chiffré lié à l'origine, refus des redirections et adresses privées, charge déterministe et empreinte SHA-256 auditée, rattrapage des périodes planifiées (DH-04).

## Sources consultées

- Documentation API DHIS2 2.40, chapitre Data (paramètres d'import `dataValueSets`, `DELETE`, `async`, codes HTTP) : <https://docs.dhis2.org/cs/develop/using-the-api/dhis-core-version-240/data.html>
- Notes de mise à jour 2.38 (enveloppe `response`, 409) : <https://docs.dhis2.org/ar/implement/software-release-information/dhis2-core-releases/dhis-core-version-238/upgrade-notes.html>
- Notes de version 2.41 (suppression des propriétés de partage historiques) : <https://dhis2.github.io/dhis2-releases/releases/2.41>
- Jetons d'accès personnels 2.40 : <https://docs.dhis2.org/en/use/user-guides/dhis-core-version-240/working-with-your-account/personal-access-tokens.html>
- Communauté DHIS2 : valeurs identiques ignorées (<https://community.dhis2.org/t/datavaluesets-import-behaviour/58393>), UID invalides refusés en 2.40 (<https://community.dhis2.org/t/error-when-importing-data-into-version-2-40-2-snapshot/56356>).
