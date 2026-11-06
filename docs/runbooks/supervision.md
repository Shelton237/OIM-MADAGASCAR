# Supervision

Exécutant : **Saturin** (mise en place et réception des alertes), Fabrice informé de tout incident visible des utilisateurs. Objectif : être prévenu d'une panne, d'une sauvegarde manquée ou d'une ingestion arrêtée **avant** l'OIM.

Le plan Prometheus / Alertmanager de l'ADR-0015 reste **proposé** (non décidé : coût et hébergement relèvent de Fabrice). En attendant, la supervision repose sur deux services externes simples et sur les sondes intégrées, décrits ici.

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
- Plan Prometheus / Alertmanager (ADR-0015) pour l'instance de production OIM.
