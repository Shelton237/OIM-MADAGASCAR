# Supervision

Exécutant : **Saturin** (mise en place et réception des alertes), Fabrice informé de tout incident visible des utilisateurs. Objectif : être prévenu d'une panne, d'une sauvegarde manquée ou d'une ingestion arrêtée **avant** l'OIM.

Le plan Prometheus / Alertmanager de l'ADR-0015 reste **proposé** (non décidé : coût et hébergement relèvent de Fabrice). En attendant, la supervision repose sur deux services externes simples et sur les sondes intégrées, décrits ici.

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

## 5. Dépendances

- **Dependabot** (`.github/dependabot.yml`) ouvre chaque lundi des PR groupées (npm, images Docker, actions GitHub). Elles suivent le circuit normal : CI verte, revue de Saturin, fusion avec l'accord de Fabrice (une fusion = une mise en production).
- **`pnpm audit --prod --audit-level=high`** s'exécute dans la CI (job « Dependency licenses ») et **bloque** la fusion sur tout avis haut ou critique non excepté : procédure et fichier d'exceptions dans `docs/runbooks/dependances-et-vulnerabilites.md`.
- **Violations de la Content Security Policy** (ADR-0026) : lignes `"msg":"csp_violation"` dans les journaux du conteneur `web`. Après chaque déploiement, vérifier qu'aucune violation `"disposition":"enforce"` n'apparaît sur un parcours normal (connexion, tableau de bord, carte, rapports) ; celles en `"disposition":"report"` viennent de la politique stricte d'observation (styles en ligne) et se traitent en tâche de fond. Écran cassé par la CSP : `CSP_REPORT_ONLY=true` dans `deploy/.env`, `docker compose up -d web`, tâche ClickUp, puis retour à `false` avec la correction.

## 6. Ce qui reste à décider (Fabrice)

- Service de surveillance externe et de signal de vie (gratuit ou payant) et destinataires des alertes.
- Plan Prometheus / Alertmanager (ADR-0015) pour l'instance de production OIM.
