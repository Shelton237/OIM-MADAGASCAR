# MDH-01 — Inventaire de l'existant « export DHIS2 » et matrice de réutilisation

**Tâche :** MDH-01 (P0), `docs/mission-dhis2/BOARD.md`. **Auteur :** agent business-analyst, programme MDP–DHIS2. **Date :** 14 novembre 2026.
**Nature :** constat lu dans le code et sur GitHub ; aucune modification de code, aucun test exécuté localement (registre npm inaccessible dans la session). Les seules preuves d'exécution citées sont des résultats de CI GitHub, consultés et non reproduits.

## 1. Base de l'inventaire

| Élément | Valeur | Source |
|---|---|---|
| Branche lue | `feature/mdh-passe-1` | `git branch --show-current` |
| Commit lu (HEAD) | `b1cf1b0a0064ea8aee4ff5b92fa98d492f20ad00` | `git rev-parse HEAD` |
| `origin/main` | `53b7e216ab9dae1664ac09393f2b495cb7be77db` (7 nov. 2026, « Make the second factor optional by default (#44) ») | `git log -1 origin/main` ; HEAD = main + 20 commits de documentation des agents (PR #49) |
| Dernier commit touchant l'export | `1fa547c` (6 nov. 2026) « Recompute the day a record leaves and harden the DHIS2 export (#40) » | `git log -- apps/worker/integrations/src/export` |
| CI de `main` (53b7e21) | **Rouge** : job « Lint, typecheck, test, build » en échec sur `packages/db/test/workflow.test.ts:571` (ordre d'un événement d'audit du workflow, sans lien avec l'export) ; e2e et licences verts ; déploiement ignoré | `gh api .../commits/53b7e21.../check-runs` puis annotations du job 128303236512 |
| CI de la branche (b1cf1b0) | Verts le 14 nov. 2026 : « Lint, typecheck, test, build » (job 132346547981), « End-to-end (Playwright, demo data) » (132346547952), « Dependency licenses » | `gh api .../commits/b1cf1b0.../check-runs` |
| CI du commit d'export #40 (1fa547c) | Vert, déployé (job `deploy` success) | idem |

**Conséquence :** la seule preuve d'exécution récente des tests d'export est la CI de la branche du 14 nov. 2026 (PostGIS de CI, `DATABASE_URL_TEST` défini dans `.github/workflows/ci.yml:43`). Sur la tête de `main`, l'échec de `packages/db` empêche de conclure pour les autres paquets.

## 2. Synthèse

Le socle d'export n'est **pas à réécrire** : la couche générique, le connecteur DHIS2 (`dataValueSets`), la lecture stricte des résumés d'import, le registre anti-doublon, les retraits, le rattrapage planifié, la garde des appels sortants, les secrets chiffrés liés à l'origine et le masquage des petits effectifs sont livrés et couverts par des tests d'intégration contre un simulateur (`FakeDhis2`).

Les écarts portent sur trois zones :

1. **Console** (`apps/web/features/admin/export/`) : partielle. Ni création ni édition de cible, ni saisie du secret, ni test de connexion, ni correspondance d'unités, d'options (COC/AOC) ou de transformation. **Dérive de contrat** entre l'interface et l'API (§4.3), non détectée parce que le test de la console simule la forme supposée par le front.
2. **Préflight** : aucun contrôle de format d'UID, aucune vérification des métadonnées DHIS2 (éléments, unités, jeux de données, périodes verrouillées), et l'option `dryRun=true` côté DHIS2 n'est jamais utilisée.
3. **Preuves** : aucun laboratoire DHIS2 réel, aucun scénario e2e sur l'export, déclencheur `on_publish` non câblé.

## 3. Inventaire vérifié

Légende d'état : **Livré** (le code fait ce qu'annonce la doc, test présent) · **Partiel** (une partie manque ou contredit la doc) · **Absent**. Réutilisation : **Tel quel** · **À compléter** · **À corriger** · **Hors programme**.

### 3.1 Couche d'export et connecteurs (`apps/worker/integrations/src/export/`)

| Fichier | Ce qu'il fait (lu dans le code) | État | Réutilisation |
|---|---|---|---|
| `connectors/types.ts` | Contrat `ExportConnector` : `configSchema`, `periodType`, `buildPayload`, `send`, `buildRetraction?`/`retract?`, `testConnection?`. `SendContext.dryRun` est prévu. | Livré | Tel quel. Point d'extension d'un éventuel connecteur e-CHIS non DHIS2 (R-IO-2). |
| `connectors/registry.ts` | Enregistre `dhis2` et `flatfile` ; `getConnector` lève `unknown_connector`. | Livré | Tel quel. |
| `connectors/dhis2.ts` | Schéma `dhis2ConfigSchema` (`baseUrl`, `authType basic|token`, `username`, `importStrategy CREATE_AND_UPDATE|CREATE|UPDATE`, `periodType`, `dataSet?`, `timeoutSeconds`, `retractRemoved` **par défaut `true`**). `POST /api/dataValueSets?importStrategy=…&dryRun=…&async=false` (+ `dataSet`). Authentification `Basic` ou `ApiToken`. Redirections refusées (`redirect: "manual"`). 401/403 non réessayés ; 429/5xx/réseau réessayables. `interpretImport` : succès seulement si statut `SUCCESS`/`OK` **et** compteurs = valeurs envoyées. Lit l'ancien format et l'enveloppe 2.38+. Retrait par `importStrategy=DELETE`. `testConnection` : `GET /api/system/info`, renvoie la version. | Livré | Tel quel pour l'envoi. À compléter pour le préflight (MDH-06) : pas de lecture de métadonnées, pas de contrôle d'UID, et `dryRun` est toujours `false` en pratique (voir `service.ts`). Valeur par défaut de `retractRemoved` à revoir (risque R2). |
| `connectors/flatfile.ts` | CSV (BOM, RFC 4180, neutralisation des formules) ou XLSX en flux, plafond `EXPORT_MAX_ROWS`. Colonnes `element, org_unit, unit_code, indicator, period, value`. | Livré | Tel quel. Peut servir de canal de repli (fichier remis au ministère) si l'API n'est pas ouverte. |
| `points.ts` | `buildPoints` : re-masque les petits effectifs (`suppressSmallCells`), filtre les états exportables, la période exacte, les correspondances, les valeurs non finies, les unités sans identifiant. Applique `scale`/`decimals`/`integer`. Clé `élément|unité|période|options`. Collision → aucune valeur envoyée (`target_conflict`). Tri déterministe. | Livré | Tel quel. C'est le noyau du préflight hors ligne (motifs d'exclusion). |
| `periods.ts` | `formatPeriodId` : `20260105`, `2026W2` (semaine ISO **sans zéro**), `202601`, `2026Q1`, `2026` ; `lastCompletePeriod`, `missedPeriods` (≤ 12, plus ancienne d'abord), `nextRunAfter` (UTC). | Livré | Tel quel. Le format hebdomadaire et le type de période du jeu de données sont à confirmer sur le laboratoire (MDH-03) et avec le ministère (EXT-07). |
| `service.ts` | CRUD de cibles (secret chiffré, vue sans secret, `credentials_required` si l'origine change), correspondances (doublons refusés `duplicate_mapping`), correspondances d'unités, test de connexion audité. Tâches : contrôle `liveEnabled`, états effectifs = cible ∩ workflow ∩ fournisseur, clé d'idempotence, file `FOR UPDATE SKIP LOCKED`, reprise 30 s → 1 h (5 essais). Le mode `dry_run` construit la charge **sans aucun appel réseau** et annonce `toRetract`. Le mode `live` n'envoie que les valeurs modifiées (`export_ledger`) sauf `force`, puis retire les valeurs disparues. Planification avec rattrapage. `enqueueOnPublishExports` est défini mais **n'est appelé nulle part** (recherche sur `apps/` et `packages/`). Les déclenchements automatiques passent en `live` dès que la cible est `liveEnabled`. | Livré, sauf `on_publish` (absent) | À compléter : brancher `on_publish` ou retirer l'option de l'interface ; ajouter un préflight (métadonnées, `dryRun=true` distant) ; rendre explicite l'autorité d'activation `liveEnabled` (risque R3). |
| `../providers.ts` + `apps/worker/analytics/src/providers.ts` (`batches.getRows`) | Fournit les lignes exportables depuis les agrégats. **Par défaut, niveau district seulement** (`level = 'district'`), niveau pays ignoré. Avec `unitCodes`, plusieurs niveaux peuvent être mélangés. `externalUnitId` = `admin_units.dhis2_org_unit_id` via `COALESCE(national_code, iom_code)`. `sites.dhis2_org_unit_id` n'est pas utilisé. | Livré (périmètre analytics) | Tel quel pour un export par district. À cadrer : niveau d'agrégation attendu par le ministère (EXT-07) et risque de double comptage si des niveaux parent et enfant sont envoyés pour le même élément. |
| `../suppression.ts` | Masquage primaire et secondaire des petites cellules. | Livré | Tel quel. |
| `../urls.ts`, `packages/db/src/outbound.ts` | Garde des appels sortants (HTTPS, pas d'adresse privée sauf liste blanche, pas de redirection) — ADR-0022. | Livré | Tel quel. Le laboratoire en réseau privé demandera `OUTBOUND_ALLOWED_PRIVATE_HOSTS` (exploitation : Saturin). |
| `../crypto.ts` | AES-256-GCM sous `SECRET_KEY`, `secretHint`, `sha256`, `stableStringify`. | Livré | Tel quel. |
| `../worker.ts` | Boucle : `enqueueDueScheduledExports` puis `processNextExportJob` ; aucun appel à `enqueueOnPublishExports`. | Livré, `on_publish` absent | À compléter (voir `service.ts`). |

### 3.2 Contrats partagés et base de données

| Fichier | Contenu | État | Réutilisation |
|---|---|---|---|
| `packages/shared/src/integrations.ts` (l. 145–243) | `EXPORT_KINDS`, `EXPORT_TRIGGERS` (`manual`, `scheduled`, `on_publish`), `exportScheduleSchema`, `createExportTargetSchema` (`liveEnabled` faux par défaut), `transformSchema`, `exportMappingSchema` (`targetElement` : chaîne de 1 à 200 caractères, **aucun contrôle d'UID**), `unitMappingSchema`, `createExportJobSchema`, `EXPORT_JOB_STATUSES`. | Livré | À compléter (data-core) si un contrôle de format d'UID DHIS2 est retenu (MDH-02/06). |
| `packages/shared/src/permissions.ts` | `export:run` détenu par `country_analyst` et `project_manager` ; `connector:manage` réservé à l'administrateur. | Livré | À confirmer avec l'OIM : qui peut déclencher un envoi réel (SRS Q10, EXT-09). |
| `packages/db/migrations/0061_integrations_export.{up,down}.sql` | Tables `export_targets` (`live_enabled` faux par défaut, contrainte sur `trigger`), `export_mappings` (unique par cible et indicateur), `export_unit_mappings`, `export_jobs` (file, charge, empreinte, résumé, artefact, essais), `export_ledger` (clé de point, empreinte de valeur). | Livré, appliquée en production | Tel quel. Toute évolution passe par une **nouvelle** migration ≥ 0088 (expand/contract), propriétaire `data-core`. |
| `packages/db/migrations/0020_geography.up.sql` (l. 29, 42, 79) | `admin_units.dhis2_org_unit_id` (unique par pays si renseigné), `sites.dhis2_org_unit_id`. | Livré | Tel quel ; à alimenter avec les UID réels (EXT-06), jamais devinés. |
| `packages/db/migrations/0004_workflow_config.up.sql`, `0082_workflow_three_levels.up.sql` | `workflow_configs.exportable_states` (défaut validé + publié). | Livré | Tel quel. |
| `packages/db/src/schema-integrations.ts` | Modèle Drizzle des tables ci-dessus (`exportJobs` l. 248). | Livré | Tel quel. |
| `packages/db/migrations/0078_retention_minimisation.up.sql` | Aucune occurrence de `export_jobs` / `export_ledger` (grep). | Absent pour l'export | À examiner par privacy-officer : durée de conservation des charges `export_jobs.payload` (agrégats, sans donnée individuelle). |

Recherche `grep -i 'dhis2|export_' packages/db/migrations/` : seules `0061`, `0020`, `0004` et `0082` sont concernées.

### 3.3 Routes API (`apps/web/app/api/(integrations)/integrations/`)

Toutes passent par `authed()` (`_lib.ts` : session et enregistrement des fournisseurs) et vérifient la permission côté serveur.

| Route | Permission | Ce qu'elle fait | État |
|---|---|---|---|
| `connectors/route.ts` GET | `connector:manage` | Liste des types (`dhis2`, `flatfile`) | Livré |
| `export-targets/route.ts` GET, POST | GET : admin = toutes, sinon cibles des projets `export:run` ; POST : `connector:manage` | Liste, création (201) | Livré |
| `export-targets/[id]/route.ts` GET, PATCH | `connector:manage` | Lecture, modification (secret en écriture seule, origine contrôlée) | Livré |
| `export-targets/[id]/test/route.ts` POST | `connector:manage` | Test de connexion (`/api/system/info`), audité | Livré |
| `export-targets/[id]/mappings/route.ts` GET, PUT | `connector:manage` | Remplacement complet, audit avant/après | Livré |
| `export-targets/[id]/unit-mappings/route.ts` GET, PUT | `connector:manage` | Remplacement complet (≤ 20 000), audit en nombre | Livré |
| `export-jobs/route.ts` GET, POST | `export:run` sur le projet | Liste ; création (202, ou 200 + `duplicateOf`) | Livré |
| `export-jobs/[id]/route.ts` GET | `export:run` | Détail (`jobView`) | Livré |
| `export-jobs/[id]/payload/route.ts` GET | `export:run` | Charge et empreinte ; `?download=1` : fichier JSON audité (`export.payload.download`), 409 `not_ready` | Livré |
| `export-jobs/[id]/retry/route.ts` POST | `export:run` | Nouvelle tâche `force` depuis `failed`/`partial`/`refused` | Livré |
| `export-jobs/[id]/artifact/route.ts` GET | `export:run` | Fichier des connecteurs fichier, audité | Livré |

Hors programme mais homonymes : `(analytics)/analytics/export/route.ts` et `apps/worker/analytics/src/export.ts` (exports de données analytiques), `datasets/[id]/regional-export/route.ts` (remise d'un lot à l'outil régional, ADR-0025), `packages/db/src/audit-export.ts` (copie NDJSON du journal d'audit). Le flux OData `feed/**` (ADR-0029) est un canal de partage en lecture, réutilisable comme alternative « pull » (TDR Q8).

### 3.4 Console (`apps/web/features/admin/export/`, page `apps/web/app/(app)/admin/export/page.tsx`)

| Fonction | Présente ? | Constat |
|---|---|---|
| Liste des cibles, état activé, « instance de test en attente » | Oui | `ExportPage.tsx` l. 274–297, contrôle `useCan("connector:manage")`. |
| Créer / modifier une cible (URL, type d'authentification, utilisateur, type de période, `dataSet`, stratégie, `retractRemoved`) | **Non** | Aucun formulaire ; seule l'API le permet. |
| Saisir / remplacer / retirer le secret | **Non** | `updateTarget` accepte `secret` dans `api.ts` mais aucun champ ne l'expose. |
| Tester la connexion | **Non** | La route existe, pas de bouton. |
| Changer le déclencheur | Oui | Liste `manual`/`scheduled`/`on_publish` ; pas d'édition du calendrier (un `scheduled` sans `schedule` est refusé par l'API, 422 `schedule_required`) ; `on_publish` est proposé alors qu'il n'est pas câblé. |
| Activer l'envoi réel (`liveEnabled`) | Oui, **par une simple case à cocher** | Ni confirmation, ni second valideur, ni trace de la décision de la direction (risque R3). |
| Correspondance des indicateurs | Partielle | Code indicateur, élément cible, activé. **Pas** de `targetOptions` (COC/AOC), **pas** de transformation, pas de liste d'indicateurs proposée, pas d'import CSV/Excel. |
| Correspondance des unités | **Non** | API seulement. |
| Essai à blanc, envoi réel avec confirmation, téléchargement du JSON | Oui | l. 241–268, 162–166. |
| Liste des envois, réessai | Partielle | Réessai pour `failed`/`partial` seulement (`refused` est accepté par l'API). Pas de filtres, pas de détail, motifs d'exclusion non affichés, pas de téléchargement d'artefact pour les fichiers plats. |
| FR/EN | Oui | Clés `adm.export.*` dans `apps/web/messages/parts/admin.{fr,en}.json`. |

#### 3.4.1 Dérive de contrat entre console et API (constat de lecture, à confirmer en recette)

`apps/web/features/admin/export/api.ts` attend des champs que l'API ne renvoie pas :

| Attendu par le front (`api.ts`) | Renvoyé par l'API (`targetView` / `jobView`, `service.ts` l. 54–101) | Effet probable à l'écran |
|---|---|---|
| `ExportTarget.secretLast4` | `secretSet`, `secretHint` | « Aucun secret » affiché même quand un secret est enregistré |
| `ExportJob.periodLabel` | `scope.period.label` | Colonne « Période » vide ; libellés d'accessibilité des boutons sans période |
| `ExportJob.importSummary` (chaîne) | `summary` (objet : compteurs, conflits, exclusions, `toRetract`) | Résumé d'import jamais affiché (« - ») : **R-DH-3 « surfaced in the administration console » non démontré** |

Le test `apps/web/features/admin/admin-sections.test.tsx` (l. 395–421) simule l'API avec la forme du front (`secretLast4`, `periodLabel`, `importSummary`) : il ne peut pas détecter l'écart. Correction attendue : MDH-04/MDH-08 (frontend + workflow-reports), avec un test de contrat sur la forme réelle.

### 3.5 Tests

| Fichier | Type | Couverture lue | Remarque |
|---|---|---|---|
| `apps/worker/integrations/test/export.test.ts` (471 l.) | Intégration (PostGIS de CI, `describeDb`) + unitaires | 21 cas : secret chiffré et lié à l'origine, redirection refusée, petites cellules, test de connexion, dry run sans envoi, états non exportables, `liveEnabled`, renvoi sans doublon, idempotence, reprise, épuisement, 401, conflits, lecture stricte (DH-01), collisions (DH-02), retraits (DH-03), rattrapage (DH-04), planification, CSV ; formats de période ; `interpretImport`. | Base de non-régression à conserver. |
| `apps/worker/integrations/test/fake-dhis2.ts` | Simulateur en mémoire | `GET /api/system/info` (version « 2.41.1 »), `POST /api/dataValueSets` (clé de valeur, `DELETE`, `dryRun`, unités inconnues → conflit, pannes, statut forcé, compteurs tronqués). | Ne simule ni les métadonnées, ni les périodes verrouillées, ni la validation des COC/AOC, ni l'affectation au `dataSet`, ni l'import asynchrone. Ne vaut pas recette nationale (TEAM.md, DoD). |
| `apps/worker/integrations/test/demo-dhis2-feed.test.ts` | Intégration sur le jeu de démonstration synthétique | Périodes DHIS2, `dataValueSets` d'un mois sans réseau, unités issues du référentiel, lots validés et publiés seulement ; flux partenaire. | Base du scénario de démonstration (MEETING-PACK étapes 1–4). |
| `apps/worker/integrations/test/routes.test.ts` (l. 34–85) | Routes | Session et `can()` sur cibles et tâches ; l'analyste peut lancer un dry run, le live est refusé ; `state_not_exportable`. | Tel quel. |
| `apps/worker/integrations/test/security.test.ts` (l. 45–80) | Unitaires | Masquage primaire/secondaire, motif `suppressed`. | Tel quel. |
| `apps/worker/integrations/test/flatfile.test.ts` | Unitaires | Plafond, classeur stable, refus au-delà du plafond. | Tel quel. |
| `apps/web/features/admin/admin-sections.test.tsx` (l. 395–421) | Composant (MSW) | Dry run possible, envoi désactivé, liste des tâches. | **À corriger** : simule une forme d'API inexacte (§3.4.1). |
| `packages/db/test/audit-export.test.ts` | — | Copie du journal d'audit ; sans rapport avec DHIS2. | Hors programme. |
| `apps/web/e2e/*.spec.ts` | e2e Playwright | **Aucun** scénario sur `/admin/export` (grep `export` : seulement les rapports). | Absent : à créer (MDH-07). |
| Laboratoire DHIS2 réel | — | **Absent** (aucun script, aucun compose, aucun jeu importable). | MDH-03. |

### 3.6 Documentation

| Document | Contenu | État |
|---|---|---|
| `docs/api/integrations.md` l. 29–44 (permissions et audit), 256–309 (export, DHIS2, fichier plat) | Contrat complet de l'export ; signale explicitement que `on_publish` n'est pas câblé (l. 280). | Livré ; décrit `secretSet`/`secretHint`/`summary`, donc conforme au backend et non au front. |
| `docs/runbooks/dhis2.md` | Ce qu'il faut demander au ministère, configuration sans instance, essai à blanc, mise en service, retraits, rattrapage. | Livré ; sera la base du guide de correspondance (SRS §14.1, livrable 6). |
| `docs/runbooks/import-referentiel-geo.md`, `docs/runbooks/power-bi.md` | Alimentation de `dhis2_org_unit_id` ; flux partenaire. | Livré |
| `docs/qa/matrice-srs.md` l. 116–128, 229 | R-IO-1 à 5 « Livré » ; R-DH-1 à 4 « Livré, à valider par l'OIM » ; question 11 ouverte. | À nuancer pour R-DH-3 (console) et R-IO-4 (`on_publish`). |
| `docs/architecture.md` l. 24, 49, 87–88, 127–131 | Flux worker → DHIS2, garde sortante, secrets liés à l'origine, petits effectifs. | Livré |
| ADR : `docs/decisions/0011`, `0019`, `0022`, `0025`, `0027`, `0029` | Exclusion des données personnelles, gel des lots, conservation et appels sortants, validation à trois niveaux, source de vérité et couche de partage. | Livré |
| `CHANGELOG.md` l. 28–34, 55–58 | Dry run téléchargeable, durcissement DH-01 à DH-04 ; consigne : faire valider `DELETE` par le ministère ou poser `retractRemoved: false`. | Livré |
| `docs/roadmap.md` l. 80 | e2e « export » encore à faire (P2). | Ouvert |

## 4. Pull requests ouvertes (14 nov. 2026)

Source : `gh api repos/CARE-BUSINESS-CONSULTING/oim-madagascar/pulls?state=open`, puis fichiers de chaque PR.

| PR | Titre | Lien avec le programme | Touche l'export ? | État de fusion |
|---|---|---|---|---|
| #49 (brouillon) | Équipe de 20 agents MDP–DHIS2 et plan pré-ateliers (documentation) | Socle du programme (agents, TEAM, BOARD, DECISIONS, MEETING-PACK) ; la branche courante en dérive | Non (docs) | `unstable` |
| #46 | Rendre déterministe le test d'audit du workflow | **Prérequis** : corrige l'échec qui rend rouge la CI de `main` (`workflow.test.ts`) ; tant qu'elle n'est pas fusionnée, aucune preuve verte sur `main` | Non | `clean` |
| #45 | Dossier de transfert (guide de reprise, base locale en une commande…) | Recoupe MDH-11 (transfert, formation) et la base locale utile au laboratoire (`deploy/dev/postgis.compose.yml`) : ne pas dupliquer (BOARD, conditions de démarrage) | Non | `clean` |
| #43 | Carte : limites administratives importées et district par défaut | Indirect : référentiel géographique (unités ↔ orgUnits) ; ne touche que `features/map/geo` | Non | `dirty` (conflits) |
| #4 | Badge de démonstration détecté automatiquement | Aucun ; touche `packages/shared/src/env.ts` | Non | `dirty` |
| #48, #47 | Mises à jour mineures npm / GitHub Actions | Aucun direct | Non (pas `integrations`) | `clean` |
| #31, #30, #29, #12 | eslint 10, vitest 5, @types/node 26, TypeScript 6 | **Risque** : versions majeures touchant `apps/worker/integrations/package.json` ; à ne pas fusionner pendant les passes 2–3 sans CI verte complète | Indirect | #12 `unstable`, autres `clean` |

Aucune PR ouverte ne modifie `apps/worker/integrations/src/export/`, `apps/web/features/admin/export/` ni la migration 0061 : pas de conflit attendu pour MDH-04 à MDH-08.

## 5. Matrice de réutilisation (synthèse)

| Brique | Décision proposée | Tâche BOARD | Propriétaire du code |
|---|---|---|---|
| Couche générique, registre, `ExportConnector` | Réutiliser tel quel | — | workflow-reports |
| Connecteur DHIS2 (envoi, lecture stricte, retrait, test) | Réutiliser ; ajouter un préflight sans modifier l'envoi | MDH-06 | workflow-reports (+ integration-qa pour les tests) |
| `buildPoints`, `periods.ts`, masquage | Réutiliser ; exposer les motifs d'exclusion à l'écran | MDH-06, MDH-08 | workflow-reports |
| Registre `export_ledger`, reprise, idempotence | Réutiliser | — | workflow-reports |
| Déclencheur `on_publish` | Câbler ou masquer dans l'interface (décision DG) | MDH-04 / MDH-08 | workflow-reports + frontend |
| Défaut `retractRemoved: true` | Revoir (désactivé par défaut tant qu'EXT-08 est ouvert) — changement de contrat, donc décision | MDH-02, MDH-06 | workflow-reports (schéma du connecteur) |
| Contrôle de format d'UID, catalogue de métadonnées | Créer | MDH-02, MDH-06 | dhis2-specialist (spécification), workflow-reports / data-core (code) |
| Console : cible, secret, test, unités, options, transformation | Compléter | MDH-04, MDH-05 | frontend (+ ux-product-designer, design-system) |
| Console : contrat `api.ts` et test MSW | Corriger en priorité (préalable à MDH-04) | MDH-04 | frontend |
| Cockpit des envois (filtres, détail, exclusions, artefact) | Compléter | MDH-08 | frontend + workflow-reports |
| `FakeDhis2` | Réutiliser pour les tests unitaires ; ne vaut pas recette | MDH-06 | integration-qa |
| Laboratoire DHIS2, scénario e2e | Créer | MDH-03, MDH-07 | devops-sre, integration-qa |
| Runbook `dhis2.md` | Réutiliser comme base du guide de correspondance | MDH-11 | documentation-trainer |
| Flux OData / fichier plat | Garder comme alternatives si le ministère préfère le « pull » ou un fichier | MDH-13 (question) | — |

## 6. Risques

| # | Risque | Gravité | Preuve | Traitement proposé |
|---|---|---|---|---|
| R1 | Console et API désaccordées (secret, période, résumé d'import) ; test qui masque l'écart | Haute (démonstration, R-DH-3) | `features/admin/export/api.ts` vs `export/service.ts` l. 54–101 ; `admin-sections.test.tsx` l. 396–403 | Corriger avant toute démonstration ; test de contrat sur `jobView`/`targetView` |
| R2 | `retractRemoved` vaut `true` par défaut : une cible créée sans précaution enverra des `DELETE` dès qu'elle sera `liveEnabled` | Haute | `connectors/dhis2.ts` (`retractRemoved: z.boolean().default(true)`) ; règle pré-ateliers « pas d'activation de suppression distante » (TEAM.md, CLAUDE.md §11) ; EXT-08 | Décision DG : défaut `false` ou préflight bloquant tant qu'EXT-08 n'est pas tranché |
| R3 | `liveEnabled` activable par n'importe quel administrateur d'une simple case ; l'activation fait passer en `live` les envois planifiés ; l'autorité de transmission (SRS Q10 : bureau pays ou siège) n'est pas configurable par projet | Haute | `ExportPage.tsx` l. 235 ; `service.ts` l. 779, 803 ; SRS §3 et §13 Q10 ; `permissions.ts` (`export:run` pour l'analyste) | Proposer double validation et motif obligatoire ; décision EXT-09 |
| R4 | `on_publish` proposé à l'écran mais jamais déclenché : configuration silencieusement inopérante | Moyenne | `worker.ts` ; recherche `enqueueOnPublishExports` ; `docs/api/integrations.md` l. 280 | Câbler ou masquer l'option |
| R5 | Aucun contrôle d'UID ni de métadonnées : une faute de frappe n'apparaît qu'à l'envoi réel (conflit DHIS2) | Moyenne | `exportMappingSchema` ; `dhis2.ts` (seul `/api/system/info` est lu) | MDH-02 / MDH-06 |
| R6 | Preuves limitées au simulateur : version, périodes verrouillées, COC/AOC, `dataSet`, format hebdomadaire `2026W2` non vérifiés sur un DHIS2 réel | Moyenne | `fake-dhis2.ts` | MDH-03, MDH-07 ; ne jamais déclarer le raccordement national terminé sur FakeDhis2 |
| R7 | CI de `main` rouge (hors export) : pas de preuve verte sur la tête de `main` | Moyenne | Annotations du job 128303236512 | Fusion de #46 (décision DG, revue Saturin) |
| R8 | Système cible de l'AMI : les TDR visent l'**e-CHIS / SIS communautaire** et ne nomment pas DHIS2 ; ils décrivent une **étude d'un mois** (calendrier indicatif 10 nov.–10 déc. 2025) | Haute (cadrage) | `TDR_Interope_rabilite__DTM_CHIS_301025.docx` : 0 occurrence de « DHIS » | EXT-01 ; ne pas présenter le connecteur DHIS2 comme réponse aux TDR sans confirmation |
| R9 | Mélange de niveaux (région et district) possible avec `unitCodes` : double comptage par agrégation DHIS2 | Moyenne | `analytics/src/providers.ts` l. 96–125 | Règle de préflight « un seul niveau par élément », à confirmer (EXT-07) |
| R10 | Conservation des charges `export_jobs.payload` non définie | Faible (agrégats seulement) | `0078_retention_minimisation.up.sql` (aucune mention) | privacy-officer (MDH-09) |
| R11 | Mises à jour majeures en attente (vitest 5, TypeScript 6, eslint 10) touchant `integrations` | Faible | PR #12, #29, #30, #31 | Geler pendant les passes 2–3 sauf décision |

## 7. Questions à remonter (proposition, à intégrer par delivery-lead dans `DECISIONS.md`)

Ces points ne figurent pas encore explicitement dans `DECISIONS.md`. L'agent ne les y inscrit pas lui-même.

- **Q-BA-01** — Le système cible est-il le DHIS2 national (HMIS), l'e-CHIS / SIS Com (et sur quelle technologie), ou les deux ? (complète EXT-01)
- **Q-BA-02** — Qui autorise l'activation de la transmission réelle, par projet : bureau pays ou siège (SRS Q10) ? Faut-il une double validation ? (complète EXT-09)
- **Q-BA-03** — Valeur par défaut de `retractRemoved` pendant la phase pré-ateliers (complète EXT-08) : décision DG demandée.
- **Q-BA-04** — Faut-il câbler le déclencheur `on_publish` ou le retirer de l'interface jusqu'au pilote ?
- **Q-BA-05** — Quel est le rôle de CBC vis-à-vis de l'étude des TDR (prestataire de l'étude, fournisseur de la plateforme démontrée en atelier, contributeur au « cadre d'intégration ») ? Le contrat signé n'a pas été examiné (`docs/mission-dhis2/README.md`).
