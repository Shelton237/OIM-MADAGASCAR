# MDP–DHIS2 — ADR proposés

- Auteur : agent `solution-architect` — 14 nov. 2026 — base lue `feature/mdh-passe-1`, commit `b1cf1b0`
- Statut de **tous** les ADR ci-dessous : **proposé**. Ils ne sont pas écrits dans `docs/decisions/` : l'orchestrateur principal les y reportera (numéros suivant ADR-0030) une fois acceptés par la Direction CBC, après revue de `data-core` et `workflow-reports` (fiche `solution-architect`). Les choix qui engagent l'OIM ou le ministère restent soumis à `DECISIONS.md`.
- Constats d'appui : [`hld.md`](hld.md), [`scenarios-panne.md`](scenarios-panne.md), [`options-laboratoire.md`](options-laboratoire.md).
- Contraintes communes : stack inchangée (ADR-0001, ADR-0002), aucun nouveau service, licences permissives (ADR-0003), rien en dur (ADR-0004), migrations additives « expand / contract » (CLAUDE.md §5), FR/EN pour tout texte d'interface.

---

## ADR-P01 — Rétractation distante (DELETE) désactivée par défaut et confirmée explicitement

- Statut : proposé
- Décideurs : Direction CBC (politique), OIM/ministère (EXT-08) ; mise en œuvre WR, DC, FE

### Contexte
`retractRemoved` vaut `true` par défaut (`connectors/dhis2.ts:27`) : après tout envoi réel complet d'une période, les valeurs connues du registre que MDP ne produit plus sont supprimées de DHIS2 (`service.ts:648-654`, `695-715`). L'essai à blanc n'en donne que le nombre (`toRetract`). Un simple changement d'orgUnit dans le référentiel déclenche ainsi des suppressions (S12). La gouvernance du programme réserve « l'activation des suppressions distantes » (TEAM.md) et demande un laboratoire sans suppressions automatiques (DECISIONS.md EXT-08).

### Décision proposée
1. Défaut `retractRemoved: false` pour toute **nouvelle** cible (schéma `dhis2ConfigSchema`).
2. Cibles existantes : pas de réécriture silencieuse ; la console signale celles qui ont `true` et demande une confirmation de l'administrateur (aucune cible réelle n'existe à ce jour selon le runbook, à vérifier en base par Saturin, non par l'agent).
3. Quand la rétractation est activée : l'essai à blanc liste les points à supprimer (clé élément/orgUnit/période/options, motif) ; l'envoi réel exige une **confirmation explicite** portant l'empreinte de cette liste ; audit distinct `export.retract.request` / `export.retract.complete` avec l'empreinte de la charge DELETE.
4. Échec transitoire de la rétractation (réseau, 5xx, 429) : nouvelle tentative avec la même attente que l'envoi, au lieu du statut `partial` immédiat.
5. Activation sur une instance nationale : décision Direction + OIM tracée (CR, date, référence), jamais par un agent.

### Conséquences
- Des valeurs obsolètes peuvent rester dans DHIS2 tant que la politique n'est pas décidée : elles sont **visibles** (liste du préflight) au lieu d'être supprimées en silence.
- Changement de comportement par défaut : entrée CHANGELOG, runbook `docs/runbooks/dhis2.md` §5 à mettre à jour.
- Propriétaires : WR (`apps/worker/integrations`), DC si le défaut ou l'audit exigent `packages/shared`, FE pour la confirmation.

---

## ADR-P02 — Préflight en deux niveaux : hors ligne obligatoire, en ligne optionnel et en lecture seule

- Statut : proposé
- Décideurs : Direction CBC ; mise en œuvre WR (MDH-06), DC (schémas partagés), dhis2-specialist (catalogue des contrôles)

### Contexte
L'essai à blanc actuel est purement local (`service.ts:656-662`) ; `dryRun=true` DHIS2 est câblé mais inutilisé (`dhis2.ts:157`, `service.ts:672`). Les échecs les plus probables en recette (période fermée, orgUnit non affectée, UID mal saisi, période non alignée) ne se découvrent qu'à l'envoi réel (S3, S7, S8).

### Décision proposée
1. **Préflight hors ligne** (toujours exécuté, pur et déterministe, dans `export/`) : format des UID (`^[A-Za-z][A-Za-z0-9]{10}$`), alignement des bornes de période sur `periodType`, mappings incomplets, collisions, exclusions par motif, impact des changements de mapping (orphelines, suppressions — S12). Résultat structuré joint à la tâche `dry_run`.
2. **Préflight en ligne** (option de la cible, désactivée par défaut, lab d'abord) : uniquement des **lectures** de métadonnées (`/api/dataElements`, `/api/dataSets/{uid}` avec orgUnits et périodes d'ouverture, `/api/categoryOptionCombos`) puis, si la cible l'autorise, `POST /api/dataValueSets?dryRun=true`. Jamais d'écriture. Le résultat indique explicitement « métadonnées live contrôlées » ou « non contrôlées » (critère MDH-06).
3. Le préflight en ligne passe par la même garde sortante (ADR-0022), le même secret lié à l'origine et produit un audit `export.preflight.*` sans charge utile.
4. Aucun appel en ligne n'est fait par le web : le préflight est une tâche (`mode: preflight` ou résumé enrichi de `dry_run`, à trancher par WR/DC) exécutée par le worker.

### Conséquences
- Un nouveau mode de tâche ou un nouveau champ de résumé : changement additif du schéma (`export_jobs_mode_chk` à élargir par une nouvelle migration si un mode est ajouté) → DC.
- Les droits du compte de service doivent couvrir la lecture des métadonnées (à demander, EXT-05).
- Pas de cache de métadonnées persistant à ce stade (évite un flux DHIS2 → MDP déguisé, EXT-02 non décidé).

---

## ADR-P03 — Exclusivité d'une tâche active par (cible, projet, période) et reprise bornée

- Statut : proposé
- Décideurs : Direction CBC ; mise en œuvre DC (index), WR (service)

### Contexte
Le contrôle de doublon est un `SELECT` puis `INSERT` non atomique ; l'index `export_jobs_idem_idx` n'est pas unique ; *Réessayer* contourne le contrôle (`service.ts:419-426`, `462-471`, migration 0061). Une tâche `running` périmée est réclamée sans limite (`service.ts:500-514`) ; l'arrêt du worker n'attend pas la fin d'un envoi (S9, S10).

### Décision proposée
1. Migration additive (plage 0070+, ADR-0016) : index **unique partiel** sur `export_jobs (target_id, idempotency_key) WHERE status IN ('queued','running','retry_wait')`, créé `CONCURRENTLY` hors transaction si la table est volumineuse (à signaler dans la PR). Avant création : contrôle qu'aucun doublon actif n'existe (procédure Saturin).
2. Service : violation 23505 → réponse `duplicateOf` ; *Réessayer* refusé (409) si une tâche de même clé est active.
3. `claimJob` : une tâche périmée dont `attempts >= max_attempts` passe en `failed` (« abandoned after worker interruption ») avec audit, au lieu d'être relancée.
4. Exploitation (Saturin, `deploy/`) : `stop_grace_period` du worker ≥ 2 × `timeoutSeconds` maximal configuré ; le délai de 15 min de reprise est rendu configurable (variable documentée dans `.env.example` et la rubrique « Exploitation » du CHANGELOG).

### Conséquences
- Plus de course entre deux déclenchements ; une tâche toxique ne boucle plus.
- Une variable d'environnement nouvelle doit être ajoutée au serveur avant la fusion (CLAUDE.md §6.6).

---

## ADR-P04 — Contrat d'API d'export versionné et typé de bout en bout

- Statut : proposé
- Décideurs : Direction CBC ; mise en œuvre DC (`packages/shared`), WR (routes), FE (client)

### Contexte
Les routes `/api/integrations/export-*` ne sont pas versionnées. Le client de la console attend `secretLast4`, `periodLabel`, `importSummary` (`features/admin/export/api.ts:13`, `26`, `29`) alors que le serveur renvoie `secretHint`, `scope.period.label`, `summary` (`service.ts:54-101`) : dérive silencieuse, invisible au typage car les types du client sont écrits à la main. La console va s'étendre (MDH-04, MDH-05, MDH-08), d'autres consommateurs peuvent apparaître (scripts de recette, laboratoire).

### Décision proposée
1. Les formes de réponse (`ExportTargetView`, `ExportJobView`, résumé d'import normalisé, résultat de préflight) deviennent des **schémas zod dans `packages/shared`**, utilisés par le service pour produire la réponse et par le client pour la typer (une seule source).
2. Version de contrat **v1** explicite : en-tête de réponse `x-mdp-api-version: export.v1` et champ `apiVersion` dans `docs/api/integrations.md` ; les chemins actuels restent valables (pas de rupture) ; toute rupture future = nouvelle version servie en parallèle pendant au moins une version applicative (même logique « expand / contract » que les migrations).
3. Résumé d'import **normalisé** (`status`, `counts`, `expected`, `conflicts: [{ kind, uid?, period?, message }]`) indépendant de la version de DHIS2 ; la réponse brute reste stockée pour l'audit.
4. Test de contrat (integration-qa) : la réponse des routes valide le schéma partagé.

### Conséquences
- Correction de la dérive actuelle de la console (prérequis de MDH-04/MDH-08).
- Pas de nouvelle bibliothèque (zod est déjà la norme du dépôt).

---

## ADR-P05 — Traçabilité exacte de ce qui a été transmis

- Statut : proposé
- Décideurs : Direction CBC ; mise en œuvre WR, DC

### Contexte
`payload` et `payload_sha256` décrivent la charge **complète** de la période ; le sous-ensemble réellement envoyé (différentiel du registre) et la charge DELETE ne sont ni stockés ni hachés (`service.ts:645`, `679`, `708`). Une recette ou un litige demande de prouver « ce qui est parti, quand, et ce que DHIS2 a répondu ».

### Décision proposée
Le résumé de la tâche et l'audit `export.job.complete` portent, pour chaque requête réseau : empreinte SHA-256 de la charge transmise, nombre de valeurs, stratégie (`CREATE_AND_UPDATE` / `DELETE`), code HTTP, statut DHIS2, horodatage. Les charges elles-mêmes restent dérivables (déterministes) et ne sont pas dupliquées. Pas de nouvelle table si le résumé JSON suffit (à trancher par DC).

### Conséquences
- Preuve opposable pour MDH-07 et MDH-12 sans données personnelles (agrégats seulement).

---

## ADR-P06 — Cibles DHIS2 rattachées à un projet et registre qualifié par projet

- Statut : proposé
- Décideurs : Direction CBC ; mise en œuvre DC, WR

### Contexte
Une cible peut être « tous projets » (`project_id NULL`, migration 0061) mais `export_ledger` est indexé par cible seule : deux projets écrivant les mêmes clés DHIS2 se comparent et s'écrasent sans détection (S12, HLD §5.3).

### Décision proposée
Option 1 (préférée, sans migration de structure) : pour `kind = 'dhis2'`, `projectId` obligatoire à la création et à la modification (validation dans le service ; cibles existantes signalées). Option 2 : colonne `project_id` nullable ajoutée à `export_ledger` (expand), écrite des deux côtés, puis clé élargie dans une version ultérieure (contract). Le choix revient à DC et WR.

### Conséquences
- Une seule source de vérité par point DHIS2 et par projet ; la détection de collision reste locale à la tâche, ce qui devient suffisant.

---

## ADR-P07 — Laboratoire DHIS2 isolé, synthétique, hors serveur de démonstration

- Statut : proposé
- Décideurs : Direction CBC (dépense éventuelle, lecture licences) ; Saturin (toute VM) ; mise en œuvre devops-sre (MDH-03)

### Contexte et options
Voir [`options-laboratoire.md`](options-laboratoire.md).

### Décision proposée
Image officielle `dhis2/core` à version figée + PostgreSQL/PostGIS, Compose dédié hors `deploy/`, base vide et métadonnées synthétiques versionnées, réinitialisation scriptée, sur poste d'abord ; VM de test seulement sur décision de dépense, exploitée par Saturin ; jamais sur le serveur de démonstration ; `play.dhis2.org` limité à l'exploration manuelle ; instance de test du ministère réservée à la recette d'intégration (EXT-05). Les réglages `ALLOW_INSECURE_OUTBOUND` et `OUTBOUND_ALLOWED_PRIVATE_HOSTS` ne sont utilisés qu'en local.

### Conséquences
- Licences : DHIS2 BSD-3-Clause ; PostGIS et le JRE embarqué (copyleft) sont imposés par DHIS2, non liés au code MDP ; lecture à acter par Fabrice au regard d'ADR-0003.

---

## Hors ADR — décisions **non** proposées ici (réservées)

- Ouverture d'un flux DHIS2 → MDP (EXT-02) ou de données individuelles (EXT-03) : hors périmètre ; exigeraient DPIA, ADR propre et décision DG/OIM.
- Envoi asynchrone et découpage des charges : à proposer **après** les mesures de MDH-10 et la volumétrie EXT-11.
- Raccordement du déclencheur `on_publish` : dépend de la règle de diffusion de l'OIM (EXT-09).
