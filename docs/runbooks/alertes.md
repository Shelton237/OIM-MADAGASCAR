# Alertes de supervision : que faire

Exécutant : **Saturin** (réception, diagnostic, correction côté serveur). Escalade : **Fabrice** (tout ce qui touche l'OIM, le ministère, un coût, ou un incident visible des utilisateurs depuis plus d'une heure). Correction de code : tâche ClickUp pour l'agent de développement (liste `06`), jamais de correctif à chaud dans un conteneur.

Source des alertes : `deploy/monitoring/prometheus/alerts.yml` (pile Prometheus optionnelle, `supervision.md` §7). Chaque e-mail d'alerte contient le lien vers la section de ce document portant son nom. Les alertes de la surveillance externe (UptimeRobot, healthchecks.io, `supervision.md` §0) se traitent avec les mêmes sections : « MDP - API health » = [MdpPublicHealthDown](#mdppublichealthdown), « mdp-worker » = [MdpWorkerDown](#mdpworkerdown), « mdp-backup » = `reprise-apres-sinistre.md` §2.

## 1. Niveaux, délais, escalade

| Niveau | Sens | Prise en compte | Rétablissement visé | Envoi | Escalade vers Fabrice |
|---|---|---|---|---|---|
| `critical` | Service rendu aux utilisateurs arrêté ou perte de données possible | 30 min (24 h/24 pendant une campagne de collecte, heures ouvrées sinon) | 2 h | `ALERT_EMAIL_CRITICAL`, immédiat, rappel toutes les heures | Si non résolue en 1 h, ou si elle touche l'OIM (KoBo, DHIS2) |
| `major` | Fonction dégradée, risque d'incident à court terme | 4 h ouvrées | 1 jour ouvré | `ALERT_EMAIL_MAJOR`, groupé 2 min, rappel toutes les 4 h | Si non résolue en 1 jour ouvré |
| `minor` | À traiter, sans urgence | 2 jours ouvrés | 1 semaine | `ALERT_EMAIL_MINOR`, groupé 10 min, rappel quotidien | Au point hebdomadaire |
| `none` | Technique (MdpWatchdog) | — | — | Jamais envoyée | — |

Une alerte `critical` masque les alertes `major` et `minor` de la même famille (label `family`), une `major` masque les `minor` : on ne reçoit que la plus grave.

Pour chaque alerte traitée : commentaire dans la tâche ClickUp d'exploitation (heure de début, cause, action, heure de fin). Une alerte qui revient plus de deux fois par semaine sans cause réelle : ajuster le seuil dans `alerts.yml` par PR (avec son test dans `prometheus/tests/alerts.test.yml`), ne pas la faire taire sur le serveur.

Faire taire une alerte connue pendant une intervention : Alertmanager › *Silences* (tunnel SSH, §2) avec une durée et un commentaire ; jamais plus de 24 h.

## 2. Outils communs (sur le serveur)

```bash
r=/opt/oim-madagascar; rel="$r/releases/$(cat $r/current-release)"
dc()  { docker compose --project-name mdp --project-directory "$rel/deploy" --env-file "$r/deploy/.env" --env-file "$rel/images.env" -f "$rel/deploy/docker-compose.prod.yml" "$@"; }
mrel="$r/releases/$(cat $r/monitoring-release)/deploy/monitoring"
mon() { docker compose --project-name mdp-monitoring --project-directory "$mrel" --env-file "$r/deploy/.env" --env-file "$r/deploy/monitoring.env" -f "$mrel/docker-compose.monitoring.yml" --profile monitoring "$@"; }
```

- État des conteneurs : `dc ps` et `mon ps` ; journaux : `dc logs --since 30m worker`.
- Interfaces (aucun port public) : depuis son poste, `ssh -L 9090:127.0.0.1:9090 -L 9093:127.0.0.1:9093 -L 9428:127.0.0.1:9428 <serveur>`, puis http://localhost:9090/alerts (Prometheus), http://localhost:9093 (Alertmanager, silences), http://localhost:9428/select/vmui (journaux).
- Journaux centralisés (filtrés : sans jeton, mot de passe, charge utile ni adresse e-mail), exemple des erreurs du worker sur 1 h :
  `curl -s http://127.0.0.1:9428/select/logsql/query --data-urlencode 'query=_time:1h service:worker level:error' | head -50`
- Détail du worker (files, rattrapage KoBo) : `supervision.md` §2.

## 3. Disponibilité

### MdpPublicHealthDown

`critical` · famille `availability` · `GET <MDP_PUBLIC_URL>/api/health` ne répond pas `200 "status":"ok"` depuis 3 min.

1. Ouvrir l'adresse depuis un poste : page d'erreur Apache, certificat, délai, ou `{"status":"degraded"}` ?
2. Comparer avec la sonde interne : dans Prometheus, `probe_success{probe="web-internal"}`.
   - interne `1`, publique `0` : Apache ou TLS. `sudo apachectl configtest`, `sudo systemctl status apache2`, `sudo tail -50 /var/log/apache2/error.log`, `sudo certbot certificates`.
   - interne `0` : application. `dc ps web` (état `unhealthy`, `restarting` ?), `dc logs --since 15m web`.
3. Réponse `degraded` : la base ne répond pas, voir [MdpPostgresDown](#mdppostgresdown).
4. Conteneur arrêté ou en boucle : voir [MdpContainerMissing](#mdpcontainermissing), [MdpContainerRestarting](#mdpcontainerrestarting).
5. Juste après un déploiement : `deploiement.md`, retour arrière à la version précédente.

Correction : redémarrer le seul service en cause (`dc up -d --no-deps web`), corriger Apache, ou revenir à la version précédente. Escalade : Fabrice prévenu à 1 h d'indisponibilité (il informe l'OIM).

### MdpLoginPageDown

`major` · famille `availability` · `/login` ne répond pas 200 depuis 5 min alors que l'API peut répondre.

1. Ouvrir `/login` depuis un poste ; code et contenu.
2. `dc logs --since 15m web | grep -i error` ; une erreur de rendu de page apparaît ici.
3. Si `/api/health` tombe aussi, traiter [MdpPublicHealthDown](#mdppublichealthdown).

Correction : redémarrer `web` ; erreur de rendu persistante = tâche ClickUp (agent de développement) avec l'extrait de journal.

### MdpHttpServerErrors

`major` · famille `availability` · au moins 3 réponses 5xx des sondes en 15 min.

Limite connue : l'application n'expose pas encore de métriques HTTP (ADR-0015, `/api/metrics` non réalisé) ; seules les requêtes des sondes (une par minute et par adresse) sont comptées. Les 5xx des utilisateurs se lisent dans les journaux.

1. Label `probe` : `api-health`, `login`, `web-internal` ou `worker`.
2. `curl -s http://127.0.0.1:9428/select/logsql/query --data-urlencode 'query=_time:30m service:web level:error'`.
3. 502/503/504 seulement en public : Apache ne joint pas `127.0.0.1:${WEB_PORT}` (conteneur redémarré, port).

Correction : selon la cause ; erreur applicative = tâche ClickUp avec l'heure et l'extrait.

### MdpSlowHealthResponse

`minor` · famille `availability` · `/api/health` met plus de 3 s depuis 15 min.

1. Charge de l'hôte : [MdpCpu](#mdpcpu), [MdpMemory](#mdpmemory).
2. Base : `dc exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT state, count(*) FROM pg_stat_activity GROUP BY 1"'` ; requêtes lentes : `supervision.md` §4 et §4 bis.

Correction : identifier le processus ou la requête ; requête applicative lente = tâche ClickUp.

### MdpTlsCertificateExpiring

`major` à moins de 21 jours (**MdpTlsCertificateExpiring**), `critical` à moins de 7 jours (**MdpTlsCertificateExpiryCritical**) · famille `tls`.

1. `sudo certbot certificates` (date d'expiration, domaine).
2. `sudo systemctl list-timers | grep certbot` ; `sudo journalctl -u certbot --since -7d`.
3. Essai : `sudo certbot renew --dry-run`.

Correction : `sudo certbot renew` puis `sudo systemctl reload apache2` ; vérifier le lendemain que la valeur `probe_ssl_earliest_cert_expiry` a changé. Échec de renouvellement (DNS, port 80 fermé) : escalade Fabrice (domaine).

## 4. Conteneurs

### MdpWorkerDown

`critical` · famille `worker` · `GET http://worker:3001/health` échoue depuis 5 min : ingestion, agrégats, exports et rapports arrêtés.

1. `dc ps worker` ; `dc logs --since 30m worker | tail -100`.
2. `unhealthy: db=…` : voir [MdpPostgresDown](#mdppostgresdown). `boss=stopped` : pg-boss n'a pas démarré (migration manquante, droits).
3. Sortie avec `heap out of memory` : `WORKER_MEM_LIMIT` et `WORKER_MAX_OLD_SPACE_MB` (`deploy/.env`) à relever ensemble.
4. Le signal healthchecks.io `mdp-worker` doit être en échec lui aussi : sinon, la sonde interne est en cause ([MdpMonitoringTargetDown](#mdpmonitoringtargetdown)).

Correction : `dc up -d --no-deps worker` ; mémoire : relever la limite (décision de coût si l'hôte manque de RAM : Fabrice).

### MdpContainerMissing

`critical` · famille `container` · cAdvisor ne voit plus le conteneur `web`, `worker`, `db` ou `pgbouncer` du projet `mdp` depuis 3 min.

1. `dc ps -a` : arrêté (`exited`), supprimé, ou recréé sous un autre projet ?
2. `docker events --since 30m --filter label=com.docker.compose.project=mdp` : qui l'a arrêté (OOM, `docker stop`, redémarrage de l'hôte).
3. `sudo dmesg -T | grep -i -E 'killed process|out of memory' | tail`.

Correction : `dc up -d --no-deps <service>` (pour `db`, d'abord vérifier le disque : [MdpDiskSpace](#mdpdiskspace)). Ne jamais lancer `dc down`.

### MdpContainerRestarting

`major` pour 3 redémarrages ou plus en 30 min (**MdpContainerRestarting**), `minor` pour un redémarrage isolé (**MdpContainerRestarted**) · famille `container`.

1. `dc ps` (colonne *STATUS*), `docker inspect --format '{{.RestartCount}} {{.State.OOMKilled}} {{.State.ExitCode}}' <conteneur>`.
2. `dc logs --since 30m <service> | tail -100` : dernière erreur avant l'arrêt.
3. `OOMKilled=true` : voir [MdpContainerMemoryNearLimit](#mdpcontainermemorynearlimit).

Correction : cause de configuration (variable manquante après déploiement : rubrique « Exploitation » du CHANGELOG) ou retour à la version précédente ; erreur applicative = tâche ClickUp.

### MdpContainerMemoryNearLimit

`minor` · famille `container` · un conteneur `mdp` utilise plus de 90 % de sa limite mémoire depuis 15 min.

1. `docker stats --no-stream` ; limites : `DB_MEM_LIMIT`, `WEB_MEM_LIMIT`, `WORKER_MEM_LIMIT` (`deploy/.env`).
2. Mémoire libre de l'hôte : `free -m`.

Correction : relever la limite si l'hôte le permet (worker : avec `WORKER_MAX_OLD_SPACE_MB` ; db : réglages `docs/ops/production-deployment.md`), puis `dc up -d --no-deps <service>` en créneau calme.

## 5. Hôte

### MdpDiskSpace

**MdpDiskSpaceHigh** (`major`, plus de 80 % depuis 15 min), **MdpDiskSpaceCritical** (`critical`, plus de 90 %), **MdpDiskWillFillIn24h** (`minor`, tendance) · famille `disk`. Rappel : 99 % le 7 nov. 2026.

1. `df -h /` ; `sudo du -xh --max-depth=1 /var/lib/docker /opt/oim-madagascar | sort -h | tail`.
2. `docker system df` : images, cache de build, volumes.
3. Sauvegardes : `ls -lh /opt/oim-madagascar/backups | tail` (rotation `BACKUP_KEEP_DAILY`, `BACKUP_KEEP_PRE`).
4. Supervision elle-même : `docker system df -v | grep mdp-monitoring` (Prometheus est plafonné par `PROMETHEUS_RETENTION_SIZE`, VictoriaLogs s'arrête d'écrire sous `VLOGS_MIN_FREE_DISK`).
5. Hôte partagé : repérer les autres applications (`sudo du` ci-dessus) ; ne rien supprimer qui ne relève pas de MDP sans l'accord de son responsable.

Correction : `docker image prune -a --filter until=168h` (images non utilisées), `docker builder prune --filter until=168h`, anciennes versions dans `releases/` (garder `current-release`, `previous-release` et `monitoring-release`). Jamais `docker volume prune` ni suppression de `pgdata`. Agrandir le disque = coût : Fabrice.

### MdpMemory

**MdpMemoryLow** (`major`, moins de 10 % disponible depuis 15 min), **MdpMemoryCritical** (`critical`, moins de 5 % depuis 5 min) · famille `memory`.

1. `free -m` ; `docker stats --no-stream --format 'table {{.Name}}\t{{.MemUsage}}'` ; `ps aux --sort=-rss | head`.
2. Hôte partagé : la consommation peut venir d'une autre application.

Correction : redémarrer le processus en cause s'il fuit ; en urgence, arrêter la pile de supervision (`mon down`, sans effet sur la production : §7.8 de `supervision.md`) libère jusqu'à 800 Mio. Manque durable de RAM : Fabrice (coût).

### MdpCpu

**MdpCpuSaturated** (`major`, plus de 95 % depuis 15 min), **MdpCpuHigh** (`minor`, plus de 85 % depuis 30 min) · famille `cpu`.

1. `top -o %CPU` ou `docker stats --no-stream`.
2. Worker occupé (recalcul d'agrégats, import massif, rapport) : normal pendant quelques minutes ; voir [MdpPgBossQueueStalled](#mdppgbossqueuestalled).
3. PostgreSQL : requêtes coûteuses, `supervision.md` §4 bis.

Correction : attendre la fin d'un traitement connu ; sinon identifier et signaler (tâche ClickUp avec la requête ou la file en cause).

## 6. PostgreSQL

### MdpPostgresDown

`critical` · famille `postgres` · postgres-exporter ne se connecte plus à la base depuis 2 min.

1. `dc ps db` ; `dc logs --since 15m db | tail -50` (disque plein, arrêt, récupération en cours).
2. `curl -s https://<site>/api/health` : `degraded` confirme que l'application est touchée aussi.
3. Seule la supervision échoue (site `ok`) : mot de passe ou droits du rôle `mdp_monitoring` (`mon logs postgres-exporter`), voir `supervision.md` §7.3.

Correction : disque plein d'abord ([MdpDiskSpace](#mdpdiskspace)), puis `dc up -d --no-deps db` ; corruption ou perte : `reprise-apres-sinistre.md`, escalade Fabrice immédiate.

### MdpPostgresConnectionsHigh

`major` · famille `postgres` · plus de 80 % de `max_connections` utilisées depuis 10 min.

1. `dc exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT application_name, state, count(*) FROM pg_stat_activity GROUP BY 1,2 ORDER BY 3 DESC"'`.
2. Beaucoup de `idle in transaction` : requête bloquée ou code fautif (coupées par `PG_IDLE_IN_TRANSACTION_TIMEOUT`).
3. Réglages PgBouncer : `PGBOUNCER_DEFAULT_POOL_SIZE`, `PGBOUNCER_MAX_CLIENT_CONN`.

Correction : redémarrer le service qui retient les connexions ; réglage durable par PR (`deploy/docker-compose.prod.yml`).

## 7. Files de traitement (pg-boss)

### MdpPgBossQueueStalled

**MdpPgBossQueueStalled** (`major`, tâche due en attente depuis plus de 30 min), **MdpPgBossQueueStalledCritical** (`critical`, plus de 2 h) · famille `pgboss` · label `queue`.

1. Le worker tourne-t-il ? [MdpWorkerDown](#mdpworkerdown).
2. Détail par file : `supervision.md` §2 (`/health/details`) ou Prometheus `mdp_pgboss_queue_jobs`.
3. `curl -s http://127.0.0.1:9428/select/logsql/query --data-urlencode 'query=_time:2h service:worker "<nom de la file>"' | tail -30`.
4. Une tâche `active` très longue bloque-t-elle la file (`mdp_pgboss_queue_jobs{state="active"}`) ?

Correction : redémarrer le worker (`dc up -d --no-deps worker`) libère les tâches expirées ; si la file reste bloquée : tâche ClickUp avec le nom de la file et les journaux. Ne jamais supprimer de lignes dans `pgboss.job` à la main.

### MdpPgBossJobsFailing

**MdpPgBossJobsFailingMajor** (`major`, 10 échecs définitifs ou plus en 1 h dans une file), **MdpPgBossJobsFailing** (`minor`, au moins 1) · famille `pgboss`.

1. File en cause (label `queue`) ; journaux du worker sur l'heure (requête du §2 avec le nom de la file).
2. Cause externe fréquente : KoBo ou DHIS2 injoignable, SMTP refusé.

Correction : cause externe → corriger la configuration ; erreur de code → tâche ClickUp avec la file, l'heure et l'extrait (sans donnée).

## 8. KoBo

### MdpKoboCatchUpLate

**MdpKoboCatchUpLate** (`major`, dernier rattrapage réussi plus vieux que 3 fois l'intervalle et 30 min), **MdpKoboCatchUpStalledCritical** (`critical`, plus de 6 h) · famille `kobo` · label `country`. Le contrôle healthchecks.io `mdp-worker` passe aussi en échec au-delà de `WORKER_CATCHUP_MAX_AGE_SECONDS` (2 h).

1. Console › Connecteur KoBo : statut, dernière erreur, formulaires en échec.
2. [MdpKoboAuthFailing](#mdpkoboauthfailing) actif ? Jeton en cause.
3. File d'ingestion bloquée ? [MdpPgBossQueueStalled](#mdppgbossqueuestalled).
4. KoBo lui-même : page d'état de KoboToolbox, essai depuis le serveur `dc exec worker node -e "fetch('<KOBO_BASE_URL>/api/v2/').then(r=>console.log(r.status))"`.

Correction : relancer un rattrapage depuis la console ; panne KoBo : attendre, le rattrapage reprend tout seul. Pendant une campagne : escalade Fabrice dès le niveau `critical` (information de l'OIM).

### MdpKoboAuthFailing

`major` · famille `kobo` · le connecteur d'un pays est configuré mais son contrôle d'authentification échoue depuis 15 min.

1. Console › Connecteur KoBo : `unauthorized` (jeton révoqué ou expiré) ou `error` (URL, réseau).
2. Le jeton appartient au compte KoBo de l'OIM : ne pas en créer un autre sans l'OIM.

Correction : nouveau jeton saisi dans la console (procédure `kobo-jour-j.md`) ; escalade Fabrice pour l'obtenir de l'OIM.

### MdpKoboFormsFailing

`minor` · famille `kobo` · au moins un formulaire en échec de rattrapage depuis 1 h.

1. Console › Connecteur KoBo › formulaires : erreur de chaque formulaire (archivé côté KoBo, droits, schéma).

Correction : archiver ou corriger le formulaire dans la console ; erreur de normalisation = tâche ClickUp.

## 9. DHIS2

### MdpDhis2ExportFailed

**MdpDhis2ExportFailed** (`major`, un export DHIS2 terminé en `failed` ou `refused` dans la dernière heure), **MdpDhis2ExportPartial** (`minor`, `partial`) · famille `dhis2`.

1. Console › Exports : tâche en échec, résumé d'import (conflits, valeurs ignorées), mode (`dry_run` ou `live`).
2. `refused` : la cible a refusé (droits, période verrouillée, élément inconnu) ; `failed` : réseau, authentification, délai.
3. Correspondances : `dhis2.md` (identifiants fournis par le ministère, jamais inventés).

Correction : correspondance ou identifiants à corriger dans la console, puis relancer l'export ; transmission réelle vers le DHIS2 national = décision de Fabrice avec l'OIM et le ministère.

### MdpDhis2ExportBacklog

`major` · famille `dhis2` · tâches d'export en attente 30 min après leur échéance, ou en cours depuis plus d'1 h, depuis 15 min.

1. Worker et file d'export : [MdpWorkerDown](#mdpworkerdown), [MdpPgBossQueueStalled](#mdppgbossqueuestalled).
2. Cible DHIS2 lente ou injoignable : journaux du worker (`_time:1h service:worker dhis2`).

Correction : redémarrer le worker ; cible indisponible : attendre les nouvelles tentatives (`max_attempts`), informer Fabrice si la transmission est attendue par le ministère.

## 10. Sécurité

### MdpLoginFailuresHigh

`minor` · famille `security` · plus de 20 échecs de connexion en 1 h, ou au moins 3 comptes verrouillés.

1. Console › Journal d'audit, filtre `auth.login_failed` / `auth.account_locked` : comptes et adresses IP concernés.
2. Une seule adresse IP sur beaucoup de comptes = essai de mots de passe ; un seul compte = utilisateur qui a oublié son mot de passe.

Correction : les comptes se verrouillent automatiquement ; IP hostile persistante : blocage au pare-feu de l'hôte (`ufw`) ; activer le second facteur pour les rôles exposés (`comptes-et-acces.md`, décision de Fabrice). Escalade Fabrice si un compte administrateur est visé.

## 11. Supervision elle-même

### MdpMonitoringTargetDown

`major` · famille `monitoring` · Prometheus ne collecte plus une cible (label `job`) depuis 10 min : les alertes qui en dépendent sont aveugles.

1. `mon ps` ; `mon logs --since 30m <service>`.
2. `job=blackbox-internal` en échec alors que le site répond : réseau `mdp_frontend` recréé (après `dc down`/`up`) ; `mon up -d blackbox-exporter`.

Correction : `mon up -d <service>`.

### MdpMonitoringQueriesFailing

`minor` · famille `monitoring` · une requête de `deploy/monitoring/postgres-exporter/queries.yaml` échoue, ou la métrique témoin `mdp_pgboss_summary_due_jobs` manque.

1. `mon logs --since 30m postgres-exporter | grep -i error` : `permission denied` (droit manquant) ou `column … does not exist` (schéma changé : nouvelle migration ou nouvelle version de pg-boss).
2. Droits : relancer `create-monitoring-role.sql` (idempotent, `supervision.md` §7.3).

Correction : schéma changé = PR qui adapte `queries.yaml` et le script de droits (agent de développement).

### MdpLogShippingErrors

`minor` · famille `monitoring` · Fluent Bit n'arrive pas à écrire dans VictoriaLogs.

1. `mon ps victorialogs` ; `mon logs --since 30m victorialogs fluent-bit`.
2. Espace libre sous `VLOGS_MIN_FREE_DISK` : [MdpDiskSpace](#mdpdiskspace).

Correction : `mon up -d victorialogs fluent-bit`. Les journaux restent lisibles avec `dc logs` (rotation Docker) pendant la panne.

### MdpWatchdog

`none` · famille `monitoring` · alerte **toujours active**, jamais envoyée. Si elle n'apparaît plus dans Alertmanager (http://localhost:9093 via tunnel), Prometheus n'évalue plus les règles ou ne joint plus Alertmanager : `mon ps`, `mon logs prometheus alertmanager`. Un relais « dead man's switch » (webhook d'Alertmanager vers un contrôle healthchecks.io) pourra s'y brancher plus tard.

## 12. Ce qui n'est pas surveillé ici

- **Sauvegarde absente ou en échec** : contrôle healthchecks.io `mdp-backup` (`supervision.md` §3), volontairement non dupliqué.
- **Latence et taux d'erreur des requêtes des utilisateurs** : pas de métriques HTTP dans l'application (ADR-0015 à réaliser) ; seules les sondes sont mesurées.
- **Disponibilité vue de l'extérieur du serveur** : la pile tourne sur le serveur qu'elle surveille ; si l'hôte tombe, elle tombe avec lui. UptimeRobot et healthchecks.io restent la référence pour ce cas.
