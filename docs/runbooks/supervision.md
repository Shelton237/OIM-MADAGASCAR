# Supervision

Exécutant : **Saturin** (mise en place et réception des alertes), Fabrice informé de tout incident visible des utilisateurs. Objectif : être prévenu d'une panne, d'une sauvegarde manquée ou d'une ingestion arrêtée **avant** l'OIM.

Le plan Prometheus / Alertmanager de l'ADR-0015 reste **proposé** (non décidé : coût et hébergement relèvent de Fabrice). La supervision en place repose sur deux services externes simples et sur les sondes intégrées (§0 à §5). Une pile Prometheus optionnelle, **prête mais inactive** tant que Saturin ne l'a pas démarrée, est décrite au §7 ; ses alertes et la conduite à tenir pour chacune sont dans [alertes.md](alertes.md).

## 0. Mise en place automatique (décision du 2 nov. 2026 : services gratuits)

Services retenus : **UptimeRobot** (plan gratuit : contrôle toutes les 5 min) pour le site, **healthchecks.io** (plan gratuit) pour les signaux de vie des sauvegardes et du worker. Destinataires des alertes : Saturin et Fabrice (contacts d'alerte des deux comptes).

1. Créer les deux comptes (adresse de l'exploitation), ajouter Fabrice et Saturin comme contacts d'alerte (UptimeRobot › *Alert Contacts* ; healthchecks.io › *Integrations* › e-mail).
2. Récupérer les clés : UptimeRobot › *Integrations & API* › **Main API key** ; healthchecks.io › projet › *Settings* › **API key (read-write)**. Elles ne vont ni dans le dépôt, ni dans ClickUp, ni dans `deploy/.env`.
3. Sur le serveur, sans Node installé sur l'hôte :

   ```bash
   r=/opt/oim-madagascar; rel="$r/releases/$(cat $r/current-release)"
   read -rs UPTIMEROBOT_API_KEY; read -rs HEALTHCHECKS_API_KEY; export UPTIMEROBOT_API_KEY HEALTHCHECKS_API_KEY
   docker run --rm -e UPTIMEROBOT_API_KEY -e HEALTHCHECKS_API_KEY -v "$rel/deploy/scripts:/s:ro" node:22-alpine \
     node /s/monitoring-setup.mjs --dry-run      # plan, aucun appel
   docker run --rm -e UPTIMEROBOT_API_KEY -e HEALTHCHECKS_API_KEY -v "$rel/deploy/scripts:/s:ro" node:22-alpine \
     node /s/monitoring-setup.mjs
   unset UPTIMEROBOT_API_KEY HEALTHCHECKS_API_KEY
   ```

   Le script (`deploy/scripts/monitoring-setup.mjs`, testé par `.github/scripts/monitoring-setup.test.mjs`) crée, s'ils n'existent pas déjà sous le même nom : « MDP - API health » (mot-clé `"status":"ok"` sur `/api/health`, §1), « MDP - Login page » (`/login`), les contrôles healthchecks.io `mdp-backup` (période 1 jour, grâce 2 h, §3) et `mdp-worker` (période 5 min, grâce 10 min, §2 bis). Il peut être relancé sans créer de doublon. `MDP_PUBLIC_URL` change l'adresse surveillée (instance OIM).
4. Il affiche deux lignes à poser : `BACKUP_HEARTBEAT_URL=…` dans `deploy/backup.env`, `WORKER_HEARTBEAT_URL=…` dans `deploy/.env` ; puis `dc up -d worker`. Ces adresses identifient les contrôles : à garder hors du dépôt et des tickets.
5. Vérifier : healthchecks.io montre `mdp-worker` « up » en moins de 5 min ; UptimeRobot montre les deux moniteurs « Up » ; provoquer une alerte d'essai (bouton *Test* des contacts) et déposer la capture dans la tâche ClickUp.

Expiration du certificat : selon le plan UptimeRobot, l'alerte d'expiration TLS peut ne pas être incluse ; certbot renouvelle à 30 jours et le moniteur `/login` tombe dès qu'un certificat expiré est servi.

## 1. Disponibilité du site : `/api/health`

`GET https://oim-madagascar.carebusinessconsulting.com/api/health` est public et ne renvoie aucune information sensible :

- `200 {"status":"ok","checks":{"database":"up"}}` : l'application répond et la base répond en moins de 2 s ;
- `503 {"status":"degraded",...}` : l'application tourne mais la base ne répond pas.

À configurer dans un service de surveillance externe (UptimeRobot, Better Stack, healthchecks.io « HTTP check », ou équivalent ; le choix et un éventuel coût sont à valider par Fabrice) :

| Réglage | Valeur |
|---|---|
| URL | `https://oim-madagascar.carebusinessconsulting.com/api/health` |
| Méthode, intervalle | `GET`, toutes les 1 à 5 minutes, depuis au moins deux régions |
| Succès | code `200` **et** corps contenant `"status":"ok"` |
| Alerte | après 2 échecs consécutifs ; courriel à Saturin et Fabrice (SMS ou messagerie si le service le permet) |
| Certificat | alerte d'expiration TLS à 14 jours (certbot renouvelle normalement à 30 jours) |

Un second contrôle sur `https://…/login` (code 200) détecte un Apache ou un certificat cassés même si l'application répond en local.

## 2. Worker : sonde Docker et `/health/details`

Le worker n'est pas exposé. Sa sonde Docker appelle `GET /health` (port interne 3001) : `200` si PostgreSQL répond à `SELECT 1` en moins de 2 s et si pg-boss est démarré, `503` sinon. Après 5 échecs, Docker marque le conteneur `unhealthy` (visible avec `docker ps`), et un déploiement qui l'attend échoue.

Diagnostic (sur le serveur) :

```bash
r=/opt/oim-madagascar; rel="$r/releases/$(cat $r/current-release)"
dc() { docker compose --project-name mdp --project-directory "$rel/deploy" --env-file "$r/deploy/.env" --env-file "$rel/images.env" -f "$rel/deploy/docker-compose.prod.yml" "$@"; }
dc exec worker node -e "fetch('http://127.0.0.1:3001/health/details').then(r=>r.text()).then(console.log)"
```

Réponse : `ok`, `db`, `boss`, `latencyMs`, et `details` :

- `queues` : pour chaque file pg-boss, les tâches `created` (en attente), `retry`, `active` et `failed`. Une file `created` qui grossit d'heure en heure = un traitement bloqué ; des `failed` qui montent = erreurs à lire dans les journaux du worker ;
- `lastCatchUpAgeSeconds` : âge du dernier rattrapage KoBo réussi. Au-delà de 3 fois l'intervalle du connecteur (15 min par défaut), vérifier Console › Connecteur KoBo et le journal d'ingestion ;
- `details` vaut `null` si ces lectures échouent (la sonde reste valable).

`/health/details` ne répond qu'en boucle locale (commande ci-dessus). Pour l'interroger depuis un autre conteneur, définir `WORKER_HEALTH_TOKEN` dans `deploy/.env` et envoyer `Authorization: Bearer <jeton>` ; ne jamais publier le port 3001 sur l'hôte.

## 2 bis. Worker : signal de vie sortant

Le worker n'est pas joignable depuis Internet : c'est lui qui se signale. Avec `WORKER_HEARTBEAT_URL` (adresse de ping du contrôle `mdp-worker`), il envoie toutes les `WORKER_HEARTBEAT_INTERVAL_SECONDS` (300 par défaut, 60 à 3600) une ligne d'état (`status=ok db=ok boss=started catchup_age_s=… pending_jobs=… failed_jobs=…`, sans adresse ni donnée) :

- vers l'adresse elle-même si la base répond, si pg-boss tourne et si le dernier rattrapage KoBo a moins de `WORKER_CATCHUP_MAX_AGE_SECONDS` (7200 par défaut ; `0` désactive ce contrôle ; aucun connecteur KoBo = pas de contrôle) ;
- vers `<adresse>/fail` sinon, ce qui déclenche l'alerte immédiatement ;
- rien du tout si le worker est arrêté ou figé : healthchecks.io alerte après la période et le délai de grâce.

La ligne reçue est visible dans l'historique du contrôle sur healthchecks.io (premier diagnostic sans se connecter au serveur). Une valeur invalide de ces variables empêche le worker de démarrer (erreur visible au déploiement) plutôt que de désactiver l'alerte en silence. Code : `apps/worker/src/heartbeat.ts`.

## 3. Sauvegardes : signal de vie

`deploy/scripts/backup.sh` (`reprise-apres-sinistre.md` §2) envoie un signal à `BACKUP_HEARTBEAT_URL` : `/start` au début, l'URL seule en cas de succès, `/fail` en cas d'échec. Dans healthchecks.io (ou équivalent), créer un contrôle « mdp-backup » :

| Réglage | Valeur |
|---|---|
| Période | 1 jour (cron 01:30) |
| Délai de grâce | 2 heures |
| Alerte | signal `/fail`, ou aucun signal de succès dans la période + délai |

Une sauvegarde silencieusement absente est le scénario le plus dangereux : ce contrôle est **obligatoire** avant toute donnée réelle.

## 4. Journaux

- Rotation des journaux des conteneurs : `json-file`, 10 Mo × 5 fichiers par service (`LOG_MAX_SIZE`, `LOG_MAX_FILE`). Lecture : `dc logs --since 1h worker`.
- PostgreSQL écrit les requêtes de plus d'une seconde (`PG_LOG_MIN_DURATION`), sans les valeurs des paramètres (`log_parameter_max_length=0` : elles peuvent contenir des données personnelles). Relire chaque semaine `dc logs --since 168h db | grep duration:` ; une même requête lente qui revient = tâche ClickUp pour l'agent de développement (liste `06`), avec le texte de la requête.
- Erreurs `canceling statement due to statement timeout` : une requête web a dépassé `PG_STATEMENT_TIMEOUT` (60 s) ; à signaler de la même façon.

## 4 bis. Requêtes les plus coûteuses : `pg_stat_statements`

L'extension (migration 0086) compte, pour chaque forme de requête, le nombre d'appels et le temps cumulé ; les constantes sont remplacées par `$1, $2…`, aucune valeur n'est conservée. Elle ne collecte qu'après la recréation du conteneur `db` avec `shared_preload_libraries=pg_stat_statements` (déjà dans `deploy/docker-compose.prod.yml`) : à faire avec l'étape de dimensionnement de la base (sauvegarde manuelle, créneau calme, `dc up -d --force-recreate db`, puis `/api/health`). Avant cela, la requête ci-dessous répond « must be loaded via shared_preload_libraries ».

```bash
dc exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'SQL'
SELECT round(total_exec_time) AS total_ms, calls, round(mean_exec_time, 1) AS mean_ms, rows,
       left(regexp_replace(query, '\s+', ' ', 'g'), 160) AS query
  FROM pg_stat_statements ORDER BY total_exec_time DESC LIMIT 15;
SQL
```

Relire chaque semaine avec les requêtes lentes du §4 ; déposer les 15 lignes dans la tâche ClickUp d'exploitation avant et après un test de charge. Remise à zéro (après une campagne) : `SELECT pg_stat_statements_reset();`. Taille : `PG_STAT_STATEMENTS_MAX` (5000 formes de requêtes).

## 5. Dépendances

- **Dependabot** (`.github/dependabot.yml`) ouvre chaque lundi des PR groupées (npm, images Docker, actions GitHub). Elles suivent le circuit normal : CI verte, revue de Saturin, fusion avec l'accord de Fabrice (une fusion = une mise en production).
- **Images Docker : Trivy** (job « Image (…) » de la CI, avant toute publication) : une vulnérabilité **critique corrigible** du système ou des paquets de l'image bloque la fusion ; les **hautes** corrigibles sont listées dans le résumé du job. Exceptions motivées : `security/trivyignore` (`docs/runbooks/dependances-et-vulnerabilites.md` §6).
- **`pnpm audit --prod --audit-level=high`** s'exécute dans la CI (job « Dependency licenses ») et **bloque** la fusion sur tout avis haut ou critique non excepté : procédure et fichier d'exceptions dans `docs/runbooks/dependances-et-vulnerabilites.md`.
- **Violations de la Content Security Policy** (ADR-0026) : lignes `"msg":"csp_violation"` dans les journaux du conteneur `web`. Après chaque déploiement, vérifier qu'aucune violation `"disposition":"enforce"` n'apparaît sur un parcours normal (connexion, tableau de bord, carte, rapports) ; celles en `"disposition":"report"` viennent de la politique stricte d'observation (styles en ligne) et se traitent en tâche de fond. Écran cassé par la CSP : `CSP_REPORT_ONLY=true` dans `deploy/.env`, `docker compose up -d web`, tâche ClickUp, puis retour à `false` avec la correction.

## 6. Ce qui reste à décider (Fabrice)

- ~~Service de surveillance externe~~ : décidé le 2 nov. 2026 (UptimeRobot et healthchecks.io, gratuits ; alertes à Saturin et Fabrice), mise en place §0.
- Plan Prometheus / Alertmanager (ADR-0015) pour l'instance de production OIM : la pile est prête (§7) ; restent à décider sa mise en service sur l'hôte partagé (environ 800 Mio de RAM et 2 à 5 Go de disque), les destinataires par niveau et le serveur SMTP d'envoi (`SMTP_HOST` vide aujourd'hui).

## 7. Pile Prometheus optionnelle (profil `monitoring`)

Exécutant : **Saturin**. Rien n'est actif tant que les étapes ci-dessous n'ont pas été faites : le fichier `deploy/monitoring/docker-compose.monitoring.yml` n'est jamais lu par `deploy.sh`, chaque service porte le profil `monitoring`, et la pile forme son propre projet Compose (`mdp-monitoring`) rattaché aux réseaux existants `mdp_backend` et `mdp_frontend` déclarés **externes** : un `down` de la supervision ne peut retirer ni conteneur, ni volume, ni réseau de la production. Prérequis : accord de Fabrice sur la mise en service (§6).

### 7.1 Composants, licences, ressources

| Service | Rôle | Image épinglée | Licence | Mémoire max |
|---|---|---|---|---|
| prometheus | collecte, règles d'alerte, rétention 15 j (`PROMETHEUS_RETENTION_TIME`) plafonnée à 2 Go (`PROMETHEUS_RETENTION_SIZE`) | `prom/prometheus:v3.5.0` | Apache-2.0 | 256 Mio |
| alertmanager | routage par niveau vers e-mail | `prom/alertmanager:v0.28.1` | Apache-2.0 | 48 Mio |
| node-exporter | disque, RAM, CPU de l'hôte | `prom/node-exporter:v1.9.1` | Apache-2.0 | 32 Mio |
| cadvisor | état, redémarrages et mémoire des conteneurs | `gcr.io/cadvisor/cadvisor:v0.52.1` | Apache-2.0 | 128 Mio |
| postgres-exporter | état de PostgreSQL + métriques métier (files pg-boss, exports DHIS2, KoBo, échecs de connexion) en lecture seule | `prometheuscommunity/postgres-exporter:v0.17.1` | Apache-2.0 | 48 Mio |
| blackbox-exporter | sondes `/api/health`, `/login` (public, TLS), web et worker (interne) | `prom/blackbox-exporter:v0.27.0` | Apache-2.0 | 32 Mio |
| fluent-bit | lecture des journaux JSON Docker, filtrage des champs sensibles | `fluent/fluent-bit:4.0.3` | Apache-2.0 | 64 Mio |
| victorialogs | stockage et recherche des journaux, conservation 30 j (`VLOGS_RETENTION`) | `victoriametrics/victoria-logs:v1.24.0-victorialogs` | Apache-2.0 | 192 Mio |

Total : **800 Mio** de limites mémoire (cible ≤ 1 Go), limites CPU par service (`MON_*_CPUS`, 2,0 cœurs au total au plus). Disque : Prometheus ≤ 2 Go ; VictoriaLogs quelques centaines de Mo pour 30 jours au volume actuel, et cesse d'écrire sous `VLOGS_MIN_FREE_DISK` (10 Gio libres) pour protéger l'hôte partagé. Grafana et Loki (AGPL) sont exclus (ADR-0003) : consultation par les interfaces de Prometheus, d'Alertmanager et de VictoriaLogs.

Ports publiés **uniquement sur 127.0.0.1** : 9090 (Prometheus), 9093 (Alertmanager), 9428 (VictoriaLogs) ; accès par tunnel SSH (`alertes.md` §2). Aucun service n'utilise le réseau de l'hôte. Les tags d'images sont vérifiés par la CI (job « Monitoring configuration » : chaque image est téléchargée) ; ils ne sont pas suivis par Dependabot (qui ne lit que `deploy/docker`) : relire les versions à chaque trimestre.

Limites connues : pas de métriques HTTP applicatives (l'application n'expose pas `/api/metrics`, ADR-0015 ; les 5xx ne sont vus que par les sondes) ; la pile tourne sur l'hôte qu'elle surveille (UptimeRobot et healthchecks.io restent la référence si l'hôte tombe) ; les sauvegardes restent surveillées par healthchecks.io (§3), sans doublon.

### 7.2 Installation pas à pas

Sur le serveur, en tant qu'exploitant (les commandes `dc` et `mon` sont définies dans `alertes.md` §2) :

1. **Choisir la version** : la pile tourne à partir des fichiers d'une version déployée. `cat /opt/oim-madagascar/current-release > /opt/oim-madagascar/monitoring-release` (ne jamais supprimer cette version lors d'un nettoyage de `releases/`), puis définir `dc`, `mrel` et `mon` (`alertes.md` §2).
2. **Vérifier la place** : `df -h /` (au moins 15 Go libres), `free -m` (au moins 1 Go disponible). Sinon, ne pas installer et en informer Fabrice.
3. **Variables** : `install -m 600 "$mrel/monitoring.env.example" /opt/oim-madagascar/deploy/monitoring.env`, puis remplir `MDP_PUBLIC_URL`, `MONITORING_SECRETS_DIR`, `ALERT_EMAIL_CRITICAL` (et `_MAJOR`, `_MINOR` si différents). Les réglages SMTP de `deploy/.env` sont repris ; ils sont **vides aujourd'hui** (§7.5).
4. **Rôle PostgreSQL en lecture seule** et fichier du mot de passe (§7.3).
5. **Vérifier les images** (registres accessibles depuis le serveur) : `mon config -q && mon pull` ; facultatif mais conseillé, épingler les empreintes : `docker image inspect --format '{{index .RepoDigests 0}}' prom/prometheus:v3.5.0` puis `PROMETHEUS_IMAGE=prom/prometheus@sha256:…` dans `monitoring.env` (idem pour chaque image).
6. **Démarrer** : `mon up -d`, puis `mon ps` (8 services `running`), `mon logs --since 5m | grep -i -E 'error|warn'` (seul l'avertissement « no alert e-mail will be sent » est attendu sans SMTP, et « extended queries.yaml config is DEPRECATED » de postgres-exporter).
7. **Contrôler** (tunnel SSH, `alertes.md` §2) : http://localhost:9090/targets, toutes les cibles `UP` ; http://localhost:9090/alerts, seules `MdpWatchdog` (toujours active) et d'éventuelles vraies alertes ; requête `mdp_pgboss_summary_due_jobs` qui renvoie une valeur ; http://localhost:9428/select/vmui, requête `_time:15m service:web` qui montre des lignes, et `_time:1d password` ou `_time:1d Bearer` sans valeur en clair.
8. **Tester l'envoi** (§7.7) et déposer les preuves dans la tâche ClickUp.
9. Production `mdp` : `dc ps` inchangé, `/api/health` à `ok`.

Mise à jour des fichiers de supervision après un déploiement : remettre le commit voulu dans `monitoring-release`, puis `mon up -d` (seuls les services dont la configuration a changé redémarrent ; Prometheus relit ses règles au redémarrage).

### 7.3 Rôle PostgreSQL `mdp_monitoring`

`deploy/monitoring/postgres-exporter/create-monitoring-role.sql` crée un rôle **en lecture seule** (`default_transaction_read_only`, `statement_timeout` 10 s, 3 connexions au plus), membre de `pg_monitor`, avec des **droits par colonne** : il compte les tâches pg-boss, les exports DHIS2, l'état des connecteurs KoBo et les événements d'audit `auth.*`, sans jamais pouvoir lire une charge utile, une adresse e-mail, une adresse IP ni une soumission. Aucun mot de passe n'est écrit dans un fichier du dépôt.

```bash
dc exec -T db sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < "$mrel/postgres-exporter/create-monitoring-role.sql"
# Mot de passe saisi deux fois, jamais affiché ni conservé dans l'historique :
dc exec db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "\password mdp_monitoring"'
# Le même mot de passe dans le fichier lu par postgres-exporter :
install -d -m 700 /opt/oim-madagascar/monitoring-secrets
( umask 077; read -rs p; printf '%s' "$p" > /opt/oim-madagascar/monitoring-secrets/postgres-exporter-password; unset p )
```

Le script s'exécute **après** le premier démarrage du worker (schéma `pgboss`) ; il peut être relancé sans risque après une migration. Vérification : `mon logs postgres-exporter | grep -i error` vide, et dans Prometheus `pg_up == 1`. Contrôle du schéma pg-boss (les colonnes `name`, `state`, `start_after`, `completed_on` de `pgboss.job` sont celles lues par `queries.yaml`) : `dc exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "\d pgboss.job"'`. Retrait : `create-monitoring-role.down.sql` (après `mon stop postgres-exporter`).

### 7.4 Ce qui est mesuré

- Hôte : disque par système de fichiers, mémoire disponible, CPU (node-exporter).
- Conteneurs des projets `mdp` et `mdp-monitoring` uniquement (les autres applications de l'hôte sont filtrées) : présence, redémarrages, mémoire face à la limite (cAdvisor).
- Sondes : `/api/health` (200 et `"status":"ok"`), `/login`, expiration du certificat (public, via Apache) ; `http://web:3000/api/health` et `http://worker:3001/health` (interne). La sonde interne du worker n'utilise que `/health`, jamais `/health/details`.
- PostgreSQL : disponibilité, connexions face à `max_connections` ; métriques métier de `deploy/monitoring/postgres-exporter/queries.yaml`, cache 60 s : `mdp_pgboss_queue_jobs` (file, état), `mdp_pgboss_pending_oldest_age_seconds`, `mdp_pgboss_failed_last_hour_jobs`, `mdp_dhis2_export_jobs_24h` (statut, mode), `mdp_dhis2_export_last_timestamp_seconds` (dernier succès, partiel, échec, refus), `mdp_dhis2_export_queue_overdue_jobs` / `_stuck_running_jobs`, `mdp_kobo_*` (âge du dernier rattrapage et du dernier webhook, intervalle, état d'authentification, par pays), `mdp_kobo_forms_failing`, `mdp_auth_events_last_hour` (`auth.login_failed`, `auth.account_locked`, `auth.mfa_failed`). L'âge du dernier webhook est mesuré mais n'alerte pas : son silence est normal hors campagne de collecte.
- Journaux : tous les conteneurs `mdp` et `mdp-monitoring` (`LOG_PROJECTS`), dans VictoriaLogs pendant `VLOGS_RETENTION` (30 j). Avant stockage, Fluent Bit (`deploy/monitoring/fluent-bit/redact.lua`) remplace par `[REDACTED]` tout champ dont le nom évoque un secret ou une charge utile (mot de passe, jeton, secret, `Authorization`, cookie, clé d'API, `payload`, `body`, `raw`, session…), masque dans le texte les identifiants `Bearer`/`Basic`, les couples `token=…`/`password=…`, les identifiants dans les URL, les JWT, les adresses de ping healthchecks.io et les adresses e-mail, et tronque les valeurs longues (`LOG_MAX_FIELD_LENGTH`). Les journaux Docker d'origine (rotation 10 Mo × 5) ne sont pas modifiés.

### 7.5 Alertes et e-mails

Règles : `deploy/monitoring/prometheus/alerts.yml` (36 règles, niveaux `critical` / `major` / `minor`, annotations résumé, responsable, délai, lien vers [alertes.md](alertes.md)) ; tests unitaires `prometheus/tests/alerts.test.yml`. Routage (`alertmanager/entrypoint.sh`, configuration générée au démarrage à partir des variables) : `critical` vers `ALERT_EMAIL_CRITICAL` immédiatement puis toutes les heures, `major` vers `ALERT_EMAIL_MAJOR` (défaut : liste critique) toutes les 4 h, `minor` vers `ALERT_EMAIL_MINOR` (défaut : liste majeure) une fois par jour. Le mot de passe SMTP est écrit dans un fichier privé en mémoire (`smtp_auth_password_file`), jamais dans la configuration.

**Bloquant** : `SMTP_HOST` est vide sur le serveur (constat du 7 nov. 2026). Sans lui (ou `ALERT_SMTP_SMARTHOST`), Alertmanager démarre avec un récepteur nul et l'annonce dans son journal : les alertes ne sont visibles que dans les interfaces (§7.2 étape 7). Le choix du serveur d'envoi (messagerie de CBC, fournisseur transactionnel) est une décision de Fabrice (coût éventuel) ; il sert aussi aux notifications de la plateforme (`configurer-notifications.md`). Facultatif, non requis : relayer `MdpWatchdog` vers un contrôle healthchecks.io par webhook (« dead man's switch »).

### 7.6 Journaux : consultation

`http://localhost:9428/select/vmui` (tunnel) ou en ligne de commande :

```bash
curl -s http://127.0.0.1:9428/select/logsql/query --data-urlencode 'query=_time:1h service:worker level:error' | head
curl -s http://127.0.0.1:9428/select/logsql/query --data-urlencode 'query=_time:24h service:web "csp_violation"' | wc -l
```

### 7.7 Test d'alerte (environnement non productif, avec preuve)

À faire sur une copie de test (serveur de recette, ou poste de Saturin avec `docker compose`), **jamais en coupant la production** :

1. Démarrer la pile de test avec les mêmes fichiers et un `monitoring.env` dont `MDP_PUBLIC_URL` pointe vers une adresse de test et `ALERT_EMAIL_CRITICAL` vers Saturin et Fabrice. Sans copie de la production, créer d'abord les réseaux attendus : `docker network create mdp_backend && docker network create mdp_frontend`.
2. Alerte de bout en bout sans rien casser : envoyer une alerte synthétique à Alertmanager :
   ```bash
   docker run --rm --network mdp-monitoring_monitoring --entrypoint /bin/amtool prom/alertmanager:v0.28.1 \
     alert add alertname=MdpTestAlert severity=critical family=test \
     --annotation=summary="Test de la chaîne d'alerte MDP" --alertmanager.url=http://alertmanager:9093
   ```
   Un e-mail `[MDP critical] FIRING MdpTestAlert` doit arriver en moins de 2 min. Variante par règle réelle : arrêter le conteneur de test `web` 4 min (`MdpPublicHealthDown` sur la copie).
3. **Preuves** à déposer dans la tâche ClickUp : capture de l'e-mail reçu (en-têtes avec la date), capture de la page *Alerts* d'Alertmanager, sortie de `mon ps`. Résoudre l'alerte de test (elle expire après 5 min) et vérifier l'e-mail `RESOLVED`.

Sur la production, une fois SMTP en place, seul le test de l'étape 2 (alerte synthétique) est autorisé.

### 7.8 Retour arrière

```bash
mon down          # arrête et retire les 8 conteneurs et le réseau "monitoring" ; volumes conservés
mon down -v       # en plus : efface les données de supervision (métriques, journaux centralisés)
```

Sans effet sur la production : projet Compose distinct (`mdp-monitoring`), réseaux de production externes (jamais supprimés par ce fichier), aucun port ni variable de `deploy/docker-compose.prod.yml` modifié. Ne jamais utiliser `--remove-orphans` avec `dc`. Puis, si la pile n'est plus voulue : retirer le rôle PostgreSQL (`create-monitoring-role.down.sql`), supprimer `/opt/oim-madagascar/monitoring-secrets`, `deploy/monitoring.env` et `monitoring-release`. Vérification : `dc ps` inchangé, `/api/health` à `ok`.
