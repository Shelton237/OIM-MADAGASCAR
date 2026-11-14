# MDP–DHIS2 — Architecture d'ensemble (HLD v1, état actuel)

- Auteur : agent `solution-architect` (programme MDP–DHIS2, MDH-01 / MDH-02 / MDH-13)
- Base lue : branche `feature/mdh-passe-1`, commit `b1cf1b0` (14 nov. 2026)
- Statut : **constat de l'existant**, aucune décision institutionnelle supposée (voir `../DECISIONS.md`). Aucun test exécuté pour produire ce document (registre npm inaccessible) : les comportements décrits sont **lus dans le code**, pas observés.
- Documents liés : [`scenarios-panne.md`](scenarios-panne.md), [`options-laboratoire.md`](options-laboratoire.md), [`adr-proposes.md`](adr-proposes.md), `docs/architecture.md`, `docs/api/integrations.md`, `docs/runbooks/dhis2.md`.

## 1. Résumé

Le chemin KoBo → DHIS2 existe déjà de bout en bout dans le code. Il ne faut pas reconstruire MDP : l'intégration DHIS2 est un **connecteur** (`apps/worker/integrations/src/export/connectors/dhis2.ts`) branché sur une couche d'export générique (`export/service.ts`, `export/points.ts`) qui ne lit que des **agrégats pré-calculés de lots validés/publiés** (ADR-0005, ADR-0019, ADR-0029).

Trois constats structurants pour la suite :

1. **Les exports n'utilisent pas pg-boss.** La table `export_jobs` sert de file, réclamée par `FOR UPDATE SKIP LOCKED` dans une boucle `setInterval` de 5 s (`apps/worker/integrations/src/worker.ts:61-84`, `export/service.ts:494-517`). Les autres domaines (ingestion, analytics, maintenance) utilisent pg-boss. Ce choix est documenté (`docs/api/integrations.md`, section « Worker » : le web crée le travail sans dépendre de pg-boss). Il n'est pas à changer, mais les invariants de reprise se lisent dans `export/service.ts`, pas dans la configuration pg-boss.
2. **L'« essai à blanc » est entièrement hors ligne.** `mode: dry_run` construit et stocke la charge sans jamais appeler DHIS2 (`export/service.ts:656-662`). Le paramètre `dryRun=true` de DHIS2 est câblé dans le connecteur (`connectors/dhis2.ts:157`) mais n'est jamais utilisé : `executeJob` passe toujours `dryRun: false` (`export/service.ts:672`). Il n'existe donc **pas de préflight en ligne** (métadonnées, affectation des orgUnits au dataSet, périodes ouvertes). Voir ADR-P02.
3. **Le déclencheur `on_publish` n'est pas raccordé.** `enqueueOnPublishExports` (`export/service.ts:791-810`) n'a aucun appelant dans le code applicatif (constat confirmé par `docs/api/integrations.md` et `docs/qa/matrice-srs.md`, ligne R-IO-4).

## 2. Diagramme d'ensemble (flux actuel)

```mermaid
flowchart LR
  subgraph Terrain["OIM — terrain"]
    KF[KoboToolbox<br/>formulaires DTM/FMP]
  end

  subgraph MDP["MDP (Docker Compose, serveur partagé)"]
    direction LR
    subgraph ING["Domaine ingestion<br/>propriétaire : ingestion"]
      WH[Webhook /api/ingestion/webhook<br/>202 + ingestion_inbox]
      CU[Rattrapage / réconciliation<br/>pg-boss]
      NO[Normalisation, géographie,<br/>quarantaine, exclusion des<br/>champs personnels ADR-0011/0027]
    end
    subgraph CORE["Domaine core / workflow<br/>propriétaires : data-core (db), workflow-reports (worker core)"]
      LOT[Regroupement en lots<br/>core.datasets.batch pg-boss]
      WF[Workflow 3 niveaux ADR-0025<br/>photographie + SHA-256 ADR-0019]
    end
    subgraph ANA["Domaine analytics<br/>propriétaire : analytics"]
      AG[(Agrégats pré-calculés<br/>analytics.tick pg-boss)]
      PRV[ExportableBatchProvider.getRows<br/>analytics/src/providers.ts:208]
    end
    subgraph INT["Domaine integrations<br/>propriétaire : workflow-reports"]
      API[Routes /api/integrations/*<br/>export-targets, export-jobs]
      Q[(export_jobs = file<br/>boucle 5 s, SKIP LOCKED)]
      PIPE[points.ts : états, mapping,<br/>unités, transformation,<br/>petits effectifs, collisions]
      LED[(export_ledger<br/>dernier envoi par point)]
      CON[Connecteur dhis2.ts<br/>POST /api/dataValueSets]
      FEED[Flux OData/CSV<br/>feed/service.ts, jetons partenaires]
    end
    DB[(PostgreSQL 16 + PostGIS<br/>audit_events écriture seule)]
    CONS[Console Administration › Export sortant<br/>features/admin/export — frontend]
  end

  subgraph EXT["Hors MDP"]
    D2[(Instance DHIS2<br/>laboratoire ou ministère<br/>EXT-05)]
    PBI[Power BI / Excel<br/>ministère, OMS, clusters]
  end

  KF -->|webhook REST Services| WH
  CU -->|API v2 KoBo| KF
  WH --> NO
  CU --> NO
  NO --> DB
  DB --> LOT --> WF
  WF -->|lots validés / publiés| AG
  AG --> PRV
  CONS -->|HTTPS + session + can()| API
  API -->|insert queued + audit| Q
  Q --> PIPE
  PRV --> PIPE
  PIPE --> LED
  PIPE --> CON
  CON -->|HTTPS, garde sortante ADR-0022<br/>sans redirection| D2
  D2 -->|ImportSummary / WebMessage| CON
  AG --> FEED
  FEED -->|GET OData v4 / CSV<br/>Bearer mdpf_…| PBI

  D2 -. "EXT-02 : flux DHIS2 → MDP<br/>N'EXISTE PAS" .-> MDP
  KF -. "EXT-03 : données individuelles<br/>N'EXISTE PAS (aucun flux)" .-> D2
```

Légende : trait plein = flux implémenté ; pointillé = flux **inexistant**, montré pour éviter tout malentendu en atelier.

## 3. Chemin KoBo → agrégats validés → DHIS2 (vérification pas à pas)

| Étape | Ce qui se passe | Où (fichier) | Propriétaire |
|---|---|---|---|
| 1. Réception | Webhook 202, corps minimisé dans `ingestion_inbox`, traitement en file pg-boss ; ou rattrapage / réconciliation | `apps/worker/ingestion/**`, routes `(ingestion)` | ingestion |
| 2. Stockage | Une révision vivante par soumission, champs personnels retirés avant stockage | `submissions` (ADR-0010, ADR-0011, ADR-0027) | ingestion / data-core |
| 3. Lots | Regroupement automatique, workflow 3 niveaux, photographie de composition à la validation/publication | `packages/db/src/batching.ts`, `workflow.ts`, `snapshots.ts` | data-core, workflow-reports |
| 4. Agrégats | Recalcul incrémental des jours sales ; écrans et sorties lisent les agrégats | `apps/worker/analytics/**` (ADR-0005) | analytics |
| 5. Sélection export | `getRows` : valeurs par unité, état le moins avancé, petits effectifs supprimés, `dhis2_org_unit_id` du référentiel | `apps/worker/analytics/src/providers.ts:208-240` | analytics |
| 6. États exportables | Intersection cible ∩ workflow du projet ∩ fournisseur, à la création **et** à l'exécution | `export/service.ts:376-382`, `413-418`, `604-607` | workflow-reports (+ data-core pour `getExportableStates`) |
| 7. Construction | Mapping indicateur → dataElement, unité → orgUnit (table par cible prioritaire), transformation, suppression secondaire, collisions exclues (`target_conflict`) | `export/points.ts:152-220` | workflow-reports |
| 8. Charge | `{ dataValues: [...] }`, empreinte SHA-256 stable, lots + empreintes de composition rattachés | `connectors/dhis2.ts:115-117`, `export/service.ts:637-645` | workflow-reports |
| 9. Essai à blanc | Stocké sur la tâche, téléchargeable (audité), **aucun appel réseau** | `export/service.ts:656-662`, route `export-jobs/[id]/payload` | workflow-reports |
| 10. Envoi réel | Refusé si `liveEnabled` faux ; différentiel via `export_ledger` ; POST `importStrategy=CREATE_AND_UPDATE` | `export/service.ts:410-412`, `602`, `664-691`, `connectors/dhis2.ts:155-188` | workflow-reports |
| 11. Lecture stricte | Succès seulement si `SUCCESS`/`OK` et compteurs = valeurs envoyées | `connectors/dhis2.ts:83-97` | workflow-reports |
| 12. Rétractation | Valeurs connues du registre non reproduites → `importStrategy=DELETE` (par défaut **activé**) | `export/service.ts:648-654`, `695-715`, `connectors/dhis2.ts:27`, `123-131` | workflow-reports |
| 13. Clôture | Statut, résumé, registre et audit dans **la même transaction** | `export/service.ts:545-592` | workflow-reports |

Conclusion : la chaîne est cohérente et respecte la règle « jamais une soumission, jamais un état non exportable, jamais un petit effectif ». Les écarts portent sur la robustesse opérationnelle et la gouvernance (sections 5 et `scenarios-panne.md`), pas sur le modèle.

## 4. Frontières de domaines et propriétaires (CLAUDE.md §7, TEAM.md)

| Frontière | Contrat existant | Règle à préserver | Propriétaire |
|---|---|---|---|
| ingestion → stockage | Table `submissions`, filtre `superseded_by IS NULL AND kobo_deleted_at IS NULL` | L'intégration ne lit **jamais** `submissions` | ingestion, data-core |
| workflow → sorties | `getExportableStates(projectId)`, `compositionsForScope` (`packages/db/src/workflow-config.ts:92`, `snapshots.ts:254`) | États exportables décidés par le workflow, revérifiés à l'exécution | data-core |
| analytics → integrations | `ExportableBatchProvider.getRows` enregistré par `registerProviders` | Pas de copie de logique d'agrégation dans l'intégration | analytics |
| integrations → DHIS2 | `ExportConnector` (`connectors/types.ts`) + registre | Un connecteur = un fichier + une ligne de registre ; rien de spécifique DHIS2 dans `service.ts` | workflow-reports |
| web → worker | Insertion de lignes `export_jobs` (statut `queued`) + audit | Pas de dépendance du web à pg-boss | workflow-reports |
| console → API | `apps/web/features/admin/export/api.ts` | Le front ne décide rien : permissions et refus côté serveur | frontend (+ ux, design-system) |
| sorties réseau | `packages/db/src/outbound.ts` (garde unique) | HTTPS, pas d'adresse privée sauf liste blanche, pas de redirection | data-core |
| exploitation | `deploy/`, `.github/` | Saturin seul ; aucun agent ne déploie | Saturin |

Toute évolution qui touche `packages/db` ou `packages/shared` (nouvelle colonne, index unique, schéma zod versionné) passe par **data-core** ; tout changement de `apps/worker/integrations` par **workflow-reports** ; les tests de contrat DHIS2 nouveaux par **integration-qa** (TEAM.md, règle 2).

## 5. Invariants et où ils sont garantis

« Garanti » = la propriété découle du code lu ; « partiel » = garantie avec trou identifié ; « non garanti » = rien dans le code ne l'assure. Les références sont `fichier:ligne` au commit `b1cf1b0`.

### 5.1 Idempotence

| Invariant | État | Où |
|---|---|---|
| Renvoyer une période ne crée pas de doublon côté DHIS2 | Garanti **si** `importStrategy=CREATE_AND_UPDATE` (défaut) : DHIS2 met à jour la clé (dataElement, orgUnit, period, COC, AOC) | `connectors/dhis2.ts:18`, `157` |
| Charge déterministe (même données + mêmes mappings = même SHA-256) | Garanti | `points.ts:217-218` (tri), `service.ts:638` (`stableStringify`) |
| Pas deux tâches identiques en vol | **Partiel** : vérification `SELECT` puis `INSERT` non atomique ; l'index `export_jobs_idem_idx` n'est **pas unique** ; `force: true` (et donc tout *Réessayer*) contourne la vérification | `service.ts:419-426`, `471`, `packages/db/migrations/0061_integrations_export.up.sql:83` |
| Différentiel « n'envoyer que ce qui a changé » | Garanti par le registre, mis à jour seulement en cas de succès | `service.ts:664-670`, `563-568` |
| Planification sans double mise en file | Garanti (compare-and-set sur `next_run_at`) | `service.ts:765-772` |

### 5.2 Reprise

| Invariant | État | Où |
|---|---|---|
| Erreur transitoire (réseau, 5xx, 429) réessayée avec attente | Garanti : 30 s, 2 min, 10 min, 30 min, 1 h, 5 tentatives | `connectors/dhis2.ts:168-171`, `185-187`, `service.ts:491`, `681-683` |
| Tâche abandonnée (worker tué) reprise | Garanti après **15 min** (`running` périmé réclamé) | `service.ts:492`, `494-517` |
| Pas de boucle infinie sur une tâche qui fait tomber le worker | **Non garanti** : la reprise d'une tâche périmée incrémente `attempts` sans jamais comparer à `max_attempts` | `service.ts:500-514` |
| Pas de trou en mode planifié | Garanti (périodes manquées, 12 max) | `periods.ts:75-88`, `service.ts:776` |
| Arrêt propre pendant un envoi | **Partiel** : `stop()` attend la boucle en cours, mais aucun `stop_grace_period` n'est défini (défaut Docker 10 s) alors que le délai DHIS2 vaut 60 s par défaut (jusqu'à 300 s) | `apps/worker/src/index.ts:131-139`, `worker.ts:78-82`, `deploy/docker-compose.prod.yml` (service `worker`), `connectors/dhis2.ts:22` |

### 5.3 Anti-conflit

| Invariant | État | Où |
|---|---|---|
| Deux mappings ne visent pas le même point DHIS2 | Garanti à l'enregistrement (422 `duplicate_mapping`) | `service.ts:276-281`, `325-328` |
| Deux valeurs sur un même point dans une tâche : aucune envoyée | Garanti (`target_conflict`) | `points.ts:205-216` |
| Deux projets d'une même cible « tous projets » (`project_id` NULL) ne s'écrasent pas | **Non garanti** : le registre est indexé par cible seule (`target_id, point_key`), sans projet ; la détection de collision est par tâche | `0061_…up.sql:86-93`, `service.ts:667` |
| Une valeur modifiée à la main dans DHIS2 n'est pas écrasée sans le savoir | **Non garanti / non détecté** : MDP ne relit jamais DHIS2 (pas d'EXT-02) ; le registre ignore les changements distants | `service.ts:664-670` |
| Format des UID (11 caractères) et type de période cohérent avec la période saisie | **Non garanti** : `targetElement` libre ≤ 200 caractères ; la console envoie `type: "custom"` et `formatPeriodId` prend la semaine/mois **du début** de période | `packages/shared/src/integrations.ts` (`exportMappingSchema`), `periods.ts:23-42`, `ExportPage.tsx` (création de tâche) |

### 5.4 Sécurité des secrets

| Invariant | État | Où |
|---|---|---|
| Secret chiffré au repos (AES-256-GCM), jamais renvoyé | Garanti | `crypto.ts:16-23`, `service.ts:54-73` (`targetView`) |
| Secret lié à l'origine de l'URL | Garanti (422 `credentials_required`) | `service.ts:216-226` |
| Secret absent des charges, journaux, audit | Garanti par construction : erreurs réseau réduites à `err.name` | `connectors/dhis2.ts:149`, `170`, `types.ts:205` |
| Requêtes sortantes : HTTPS, pas d'adresse privée, pas de redirection | Garanti (garde unique) | `packages/db/src/outbound.ts:224-256`, `urls.ts:235-238` |
| Activation de la transmission réelle réservée à la décision DG | **Partiel** : refus serveur tant que `liveEnabled` est faux, mais tout administrateur (`connector:manage`) peut cocher la case, sans confirmation ni second regard | `service.ts:235`, route `export-targets/[id]/route.ts:17-21`, `ExportPage.tsx:235` |

### 5.5 Audit

| Invariant | État | Où |
|---|---|---|
| Création/modification de cible, mappings, unités : audit dans la même transaction | Garanti | `service.ts:181-191`, `244-255`, `297-308`, `333-344` |
| Demande d'export et clôture : audit transactionnel | Garanti (`export.dry_run.request`, `export.job.request`, `export.job.complete`, `export.job.retry_scheduled`) | `service.ts:441-451`, `573-590` |
| Téléchargement de la charge audité | Garanti | `export-jobs/[id]/payload/route.ts:27-33` |
| Trace exacte de ce qui a été envoyé | **Partiel** : `payload`/`payload_sha256` stockés sont ceux de la charge **complète** ; le sous-ensemble réellement transmis (différentiel) et la charge de rétractation ne sont ni stockés ni hachés, seulement comptés | `service.ts:645`, `679-680`, `708` |

### 5.6 Observabilité

| Invariant | État | Où |
|---|---|---|
| Statut, erreur, résumé d'import par tâche | Garanti (table + API + console) | `service.ts:545-562`, `connectors/dhis2.ts:85` |
| Métriques (profondeur de file export, échecs) | **Non garanti** : `/health/details` ne compte que `pgboss.job` ; `export_jobs` n'y figure pas ; ADR-0015 (Prometheus) seulement « proposé » | `apps/worker/src/index.ts` (sonde `details`) |
| Alerte sur échec d'export | **Non garanti** : aucune notification n'est émise par la couche d'export | (absence constatée par recherche `export` dans les notifications) |
| Lisibilité dans la console | **Partiel** : le client attend `periodLabel`, `importSummary`, `secretLast4`, que l'API ne renvoie pas (`jobView` renvoie `scope`, `summary` ; `targetView` renvoie `secretHint`) | `features/admin/export/api.ts:13`, `26`, `29` vs `service.ts:54-101` |

### 5.7 Réversibilité

| Invariant | État | Où |
|---|---|---|
| Désactiver une cible arrête les envois, y compris déjà en file | Garanti (revérifié à l'exécution) | `service.ts:601-602` |
| Retirer une valeur devenue obsolète | Garanti techniquement (DELETE) — **activé par défaut**, ce qui contredit la prudence de `DECISIONS.md` EXT-08 | `connectors/dhis2.ts:27`, `service.ts:648-654` |
| Annuler un envoi déjà fait | **Non garanti** : aucune opération « défaire la tâche N » ; seule la rétractation implicite d'une période complète existe | — |
| Retour arrière applicatif | Garanti par la livraison continue (`previous-release`, ADR-0017) ; pas de retour arrière des données DHIS2 | ADR-0017 |

## 6. Flux OData / Power BI (rappel, ADR-0029)

Le flux de données validées partage la même source que DHIS2 (agrégats des lots validés/publiés, petits effectifs masqués) : un chiffre validé est identique dans les deux canaux. Accès par jeton partenaire haché, portée par collection/niveau, limite de débit, journal d'accès, audit quotidien (`feed/tokens.ts:157-240`, `feed/service.ts:142-171`, `feed/data.ts:272-293`). Ce flux est **en lecture seule et sortant** ; il n'est pas un canal DHIS2 → MDP.

## 7. Séquence d'un export : essai à blanc puis envoi réel

```mermaid
sequenceDiagram
  autonumber
  actor A as Administrateur / analyste
  participant C as Console (features/admin/export)
  participant W as API web (integrations)
  participant DB as PostgreSQL (export_jobs, ledger, audit)
  participant K as Worker integrations (boucle 5 s)
  participant P as Fournisseur analytics (getRows)
  participant D as DHIS2 (lab ou national)

  rect rgb(240,240,240)
  note over A,D: Phase 1 — essai à blanc (aucun appel à DHIS2)
  A->>C: Essai à blanc (période)
  C->>W: POST /export-jobs {mode: dry_run}
  W->>W: session + export:run sur le projet
  alt état non exportable
    W-->>C: 422 state_not_exportable
  else tâche identique en vol
    W-->>C: 200 duplicateOf
  else
    W->>DB: INSERT export_jobs (queued) + audit export.dry_run.request (même transaction)
    W-->>C: 202 job
  end
  K->>DB: claim (FOR UPDATE SKIP LOCKED) → running, attempts+1
  K->>DB: revérifie cible active + états exportables
  K->>P: getRows(états, période, indicateurs mappés)
  P-->>K: lignes agrégées (petits effectifs supprimés)
  K->>K: buildPoints (exclusions motivées), payload, SHA-256, toRetract
  K->>DB: status dry_run + payload + résumé + audit export.job.complete
  A->>C: Télécharger le JSON
  C->>W: GET /export-jobs/:id/payload?download=1
  W->>DB: audit export.payload.download
  W-->>A: dataValueSets JSON (validation hors ligne avec le ministère)
  end

  rect rgb(225,235,250)
  note over A,D: Phase 2 — envoi réel (après décision DG : liveEnabled)
  A->>C: Envoyer maintenant (confirmation)
  C->>W: POST /export-jobs {mode: live}
  alt liveEnabled = false
    W-->>C: 409 live_disabled
  else
    W->>DB: INSERT queued + audit export.job.request
    W-->>C: 202
  end
  K->>DB: claim → running
  K->>P: getRows
  K->>K: buildPoints, différentiel avec export_ledger
  K->>D: POST /api/dataValueSets?importStrategy=CREATE_AND_UPDATE&dryRun=false&async=false
  alt réseau / délai / 5xx / 429
    D--xK: erreur transitoire
    K->>DB: retry_wait + next_attempt_at (30 s…1 h) + audit retry_scheduled
  else 3xx
    D-->>K: redirection (jamais suivie)
    K->>DB: failed « configure the final URL » + audit
  else 401 / 403
    D-->>K: refus d'identifiants
    K->>DB: failed, sans nouvelle tentative + audit
  else 409 / ERROR / WARNING / conflits / compteurs incomplets
    D-->>K: ImportSummary avec conflits
    K->>DB: partial (si imported+updated>0) ou failed, registre NON mis à jour + audit
  else SUCCESS/OK et compteurs complets
    D-->>K: ImportSummary
    opt valeurs obsolètes et retractRemoved (défaut true)
      K->>D: POST /api/dataValueSets?importStrategy=DELETE
      alt échec
        D-->>K: erreur
        K->>DB: partial, valeurs envoyées inscrites au registre, obsolètes conservées
      else succès
        D-->>K: deleted
      end
    end
    K->>DB: succeeded + registre + audit export.job.complete (une transaction)
  end
  A->>C: lit statut / résumé ; Réessayer (failed/partial) = nouvelle tâche force:true
  end
```

## 8. Ce qui n'existe pas (à ne pas annoncer en atelier)

| Élément | Constat | Décision attendue |
|---|---|---|
| **Flux DHIS2 → MDP** (EXT-02) | Aucun client de lecture DHIS2 hors `GET /api/system/info` ; aucune table de métadonnées DHIS2 ; aucune réconciliation des valeurs distantes | Sens des flux à confirmer par l'OIM/ministère |
| **Données individuelles** (EXT-03) | Aucun connecteur Tracker/événements ; la couche d'export ne lit que des agrégats (`getRows`) ; la charge ne contient jamais de soumission | **Aucun flux individuel par défaut** ; toute ouverture exigerait DPIA, ADR et décision DG/OIM |
| Préflight en ligne des métadonnées | Non implémenté (`dryRun` DHIS2 jamais utilisé) | ADR-P02 ; tâche MDH-06 |
| Déclencheur « à la publication » | Code présent, non raccordé | Raccordement par workflow-reports si l'OIM le souhaite |
| Envoi asynchrone / découpage des grosses charges | Une seule requête synchrone par tâche, quelle que soit la taille | À dimensionner après MDH-10 (volumétrie EXT-11) |
| Métriques et alertes d'export | Absentes | ADR-0015 à mettre en œuvre (Saturin / devops-sre) |
| Contrat d'API d'export versionné | Routes non versionnées, dérive constatée entre client et serveur | ADR-P04 |

## 9. Hypothèses (non vérifiées, à confirmer en laboratoire MDH-03)

- Les réponses DHIS2 des versions visées (2.38 à 2.41+) suivent les deux formes lues par `parseImportSummary` ; le test actuel repose sur `test/fake-dhis2.ts`, qui ne reproduit ni le code HTTP 409 des versions récentes, ni les conflits « période verrouillée » ou « unité non affectée au jeu de données ».
- `importStrategy=DELETE` sur `/api/dataValueSets` supprime (ou marque supprimé selon la version) sans exiger de valeur ; le comportement exact (suppression logique, journal d'audit DHIS2) est à observer.
- Une instance qui redirige les requêtes non authentifiées vers la page de connexion produirait une erreur « redirect » plutôt que 401 : à vérifier pour orienter le diagnostic.
