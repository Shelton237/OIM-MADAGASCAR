# ADR-0022 — Conservation, minimisation et sorties sûres des données

- Statut : accepté le 2 nov. 2026 (Fabrice) : durées par défaut confirmées, charges brutes 24 mois (voir ADR-0027) ; à soumettre au point focal protection des données de l'OIM. Proposé initialement (les durées par défaut et l'activation de la minimisation engagent l'OIM : décision de Fabrice, CLAUDE.md §8)
- Date : 2026-10-14

## Contexte
Les contre-analyses de sécurité ont relevé plusieurs écarts avec R-NF-10, R-NF-14, R-NF-15, R-NF-16 et la loi malgache 2014-038 sur les données personnelles :

- **Secrets envoyés à un nouvel hôte** : changer l'URL du serveur KoBo ou d'une cible DHIS2 gardait le jeton enregistré, qui partait alors vers la nouvelle adresse (le fournisseur d'IA était déjà protégé, ADR-0018).
- **Requêtes sortantes non bornées (SSRF)** : toute URL `https` était acceptée, adresses privées comprises (métadonnées du nuage `169.254.169.254`, services internes), sans contrôle DNS, redirections suivies ; KoBo acceptait `http`.
- **Archives piégées** : un modèle de rapport (DOCX/XLSX = ZIP) était décompressé sans limite, et le corps de la requête lu entièrement avant tout contrôle de taille.
- **Petits effectifs** : le seuil `minCellSize` ne s'appliquait qu'aux écrans ; rapports, IA et exports DHIS2 recevaient les petites cellules.
- **Conservation** : les charges brutes (révisions remplacées, soumissions supprimées dans KoBo), les journaux d'IA et les notifications étaient gardés sans limite ; les tâches pg-boss gardaient le corps brut des webhooks (données personnelles avant exclusion des champs) ; aucune procédure pour répondre à une demande d'accès ou d'effacement.
- **Journal d'audit** : protégé par déclencheurs, mais modifiable par un rôle propriétaire et sans copie hors base.

## Décision
1. **Garde des URL sortantes**, unique et partagée par KoBo, DHIS2 et l'IA (`packages/db/src/outbound.ts`) :
   - HTTPS seulement ; `http` seulement si `ALLOW_INSECURE_OUTBOUND=true` (développement, tests ; l'ancien `INTEGRATIONS_ALLOW_HTTP=true` reste lu) ;
   - pas d'identifiants dans l'URL ;
   - à l'enregistrement : adresse littérale ou `localhost` refusée si elle n'est pas publique ; avant chaque appel : le nom est résolu (toutes les adresses) et refusé si une seule est privée, de bouclage, lien-local, CGNAT, multidiffusion, documentation ou réservée (IPv4 et IPv6, formes IPv4-mappées, NAT64, 6to4 comprises), sauf hôte listé dans `OUTBOUND_ALLOWED_PRIVATE_HOSTS` (serveur KoBo interne de l'OIM) ;
   - redirections jamais suivies (`redirect: "manual"`) : une réponse 3xx est une erreur qui nomme l'origine visée ; l'administrateur configure l'URL finale.
   Erreur publique : `422 outbound_refused` avec `details.reason`.
2. **Secrets liés à l'origine** (schéma, hôte, port) pour KoBo et DHIS2, comme pour l'IA : changer d'origine sans fournir le secret dans la même requête est refusé (`422 credentials_required`). Le jeton KoBo de l'environnement n'est utilisé qu'avec l'origine de `KOBO_BASE_URL`. La mise à jour d'une cible d'export vérifie aussi que le projet appartient au pays (comme la création).
3. **Modèles de rapport** : corps lu en flux avec plafond (10 Mo + enveloppe) avant l'analyse multipart ; avant tout analyseur, le répertoire central du ZIP est lu : 1000 entrées au plus, 50 Mo décompressés au plus, chaque entrée décompressée avec une limite de sortie (les tailles déclarées ne sont pas crues) ; ZIP64 et archives chiffrées refusés.
4. **Petits effectifs côté serveur** : le fournisseur de valeurs (rapports, IA) et celui des exports appliquent le seuil du projet (`settings.analytics.minCellSize`, 5 par défaut) avec les règles des écrans (total national jamais masqué ; unités et sites cellule par cellule ; catégories d'une ventilation masquées ensemble si sa base est sous le seuil) et une **suppression secondaire simple** : si une seule cellule d'un groupe est masquée, la plus petite suivante l'est aussi. Les valeurs portent `suppressed: true` ; l'export les exclut (motif `suppressed`), y compris si le fournisseur ne l'a pas fait (défense en profondeur). `IndicatorValue.base` est rempli, ce qui rend exacte la règle de l'IA.
5. **Conservation par projet** (migration 0078, table `retention_policies`, réglage `settings:manage` audité `retention.policy.update`), purge quotidienne `core.retention.purge` (03:23 UTC) :
   - charge brute des révisions remplacées et des soumissions supprimées dans KoBo effacée (`{}`) après 180 jours par défaut, avec le nom de l'enquêteur et les pièces jointes ;
   - minimisation optionnelle (désactivée par défaut) des charges de plus de N mois : seuls restent les identifiants KoBo et les questions lues par les indicateurs et la normalisation, pour que le recalcul nocturne des agrégats donne les mêmes chiffres ;
   - journaux d'IA supprimés après 365 jours (l'événement d'audit garde l'empreinte), notifications envoyées ou abandonnées après 90 jours ;
   - colonnes `payload_purged_at` / `payload_purge_kind` sur `submissions` ; les champs normalisés, les agrégats et l'audit sont conservés ; un événement `retention.purge` (acteur système) donne les compteurs de chaque passage.
6. **Webhook par référence** : le corps brut attend dans `ingestion_inbox` (supprimé après traitement, au dernier essai, ou après 7 jours) ; la tâche pg-boss ne porte que l'identifiant de la ligne. Les tâches antérieures, qui portent la charge, restent acceptées.
7. **Droit d'accès et d'effacement** : API `GET/POST /api/core/retention/submissions` (par `_uuid` ou `_id` KoBo, métadonnées seulement, effacement audité `retention.erase_submission` avec un motif) et procédure `docs/runbooks/suppression-et-droit-acces.md`.
8. **Audit** : rôle de base distinct pour l'application avec seulement `INSERT, SELECT` sur `audit_events` (procédure dans le runbook) ; export quotidien optionnel en NDJSON (`AUDIT_EXPORT_DIR`, un fichier par jour UTC avec empreinte SHA-256, jamais réécrit).

## Conséquences
- Variables nouvelles : `ALLOW_INSECURE_OUTBOUND`, `OUTBOUND_ALLOWED_PRIVATE_HOSTS`, `AUDIT_EXPORT_DIR` (et `RETENTION_PURGE_CRON`, facultative). Un serveur KoBo interne doit être listé avant la mise en production, sinon le connecteur passe en erreur « refused ».
- Risque accepté : la vérification DNS précède l'appel, qui résout le nom à nouveau (rebinding DNS entre les deux non empêché) ; le fixer demande un agent HTTP dédié.
- La minimisation est irréversible : les filtres ponctuels sur des questions non utilisées par les indicateurs ne s'appliquent plus aux réponses minimisées ; un retraitement reste possible (champs de normalisation conservés), pas pour les charges effacées.
- La suppression secondaire est simple (une cellule de plus par groupe) : elle n'empêche pas toutes les déductions croisées (plusieurs niveaux, plusieurs périodes). Les séries et ventilations des rapports structurés (`getSeries`, `getBreakdown`) ne sont pas encore masquées côté serveur.
- Les modèles déjà en base avant ce changement ne sont pas re-contrôlés (administrateurs seulement).
- Les tâches pg-boss terminées avant ce changement gardent leur charge jusqu'à leur suppression par la rétention de pg-boss.

## Amendements
- **2026-11-01 (ADR-0027, audit externe B3/B4)** : §5, la minimisation n'est plus « désactivée par défaut » : les projets sans politique enregistrée suivent `RETENTION_RAW_PAYLOAD_MONTHS_DEFAULT` (24 mois ; `0` = conserver), et l'API comme l'écran signalent qu'une décision du responsable des données est attendue. §6, le corps du webhook est minimisé **avant** d'entrer dans `ingestion_inbox` quand le formulaire est connu et rattaché, la durée de secours passe de 7 jours à `INBOX_FALLBACK_TTL_HOURS` (48 h) avec un balayage horaire.
