# Déploiement en production

Cible : `https://oim-madagascar.carebusinessconsulting.com`. Pile Docker existante dans `/opt/oim-madagascar`, serveur partagé, reverse proxy Apache et TLS certbot. Le web écoute sur `127.0.0.1:3210`. Le pipeline met à jour cette installation ; le provisionnement initial reste distinct.

## CI et publication

`.github/workflows/ci.yml` s'exécute sur les pull requests, les push sur `main` et à la demande : lint, types, migrations, tests, build et licences. Les suites d'intégration utilisent `DATABASE_URL_TEST` sur un service PostGIS éphémère et s'exécutent successivement : chacune réinitialise la même base. Les tests du script de déploiement couvrent le succès et les échecs de sauvegarde, migration et santé.

Après réussite des contrôles, les images web, worker et tools (migrations) sont construites. Sur `main`, elles sont publiées par `GITHUB_TOKEN` sur GHCR :

```text
ghcr.io/care-business-consulting/oim-madagascar-web:sha-<SHA complet>
ghcr.io/care-business-consulting/oim-madagascar-worker:sha-<SHA complet>
ghcr.io/care-business-consulting/oim-madagascar-tools:sha-<SHA complet>
```

Les pull requests construisent sans publication. Le déploiement enregistre les digests exacts des images dans le manifeste de release.

## Configuration GitHub à effectuer une fois

L'environnement **production** identifie les déploiements. Dans Settings → Environments, restreindre ses branches à `main` si ce réglage est disponible. Ne pas configurer de reviewers requis ou de délai d'attente pour que le déploiement reste automatique.

| Secret de l'environnement | Valeur |
|---|---|
| `DEPLOY_HOST` | Nom DNS ou IPv4 du serveur SSH |
| `DEPLOY_USER` | Compte dédié pouvant écrire dans le répertoire et utiliser Docker |
| `DEPLOY_SSH_KEY` | Clé privée dédiée sans passphrase pour l'automatisation |
| `DEPLOY_KNOWN_HOSTS` | Entrée known_hosts vérifiée ; port non standard : `[hôte]:port` |

Variables facultatives : `DEPLOY_PORT` (défaut `22`) et `DEPLOY_PATH` (défaut `/opt/oim-madagascar`, chemin absolu sans espace). Vérifier l'empreinte du serveur par un canal fiable avant de renseigner known_hosts. Le workflow utilise la vérification SSH stricte.

Autoriser Actions et la création de packages GHCR dans le dépôt et l'organisation. Protéger `main` en exigeant les checks qualité, licences et les trois builds d'images. Ces réglages et les secrets ne sont pas créés par les fichiers du dépôt.

## Préparation du serveur

Prérequis : pile `mdp` existante avec base en fonctionnement, Docker, Compose v2 avec `--wait`, Bash, `flock`, espace disque pour les images et sauvegardes. Le compte SSH doit écrire dans `DEPLOY_PATH` et utiliser Docker sans sudo interactif. L'accès Docker donne des privilèges élevés : utiliser un compte et une clé dédiés.

Conserver les secrets applicatifs uniquement dans `/opt/oim-madagascar/deploy/.env`, mode `600`, suivant `deploy/.env.example`. Garder les variables bootstrap existantes : Compose interpole également le service optionnel. Le nom de projet `mdp`, les volumes, les ports et Apache sont conservés.

Le workflow utilise `GITHUB_TOKEN` avec `packages: read` pour télécharger les images privées. Le token est transmis sur l'entrée standard SSH et stocké dans un répertoire Docker temporaire, supprimé à la fin du déploiement. Aucun secret GHCR supplémentaire n'est nécessaire. Les packages doivent rester liés au dépôt pour que son token puisse les lire.

Pour un déploiement exécuté manuellement hors GitHub Actions, connecter **le compte serveur utilisé par SSH** avec un token `read:packages` ayant accès aux trois packages (et autorisé SSO si nécessaire) :

```bash
read -rsp 'GHCR token: ' registry_token; echo
printf '%s' "$registry_token" | docker login ghcr.io -u <compte-github> --password-stdin
unset registry_token
```

Les secrets applicatifs et de base restent sur le serveur. Prévoir une rétention des sauvegardes, une copie hors serveur et un test de restauration.

## Lancer une mise à jour

1. Pousser sur `main`. **CI** exécute les contrôles et publie les images du commit.
2. Après sa réussite, **Deploy production** démarre automatiquement via `workflow_run`. Une CI en échec ou annulée et les pull requests ne déclenchent pas de déploiement.
3. Le workflow utilise le SHA exact de la CI réussie, vérifie son appartenance à `main`, puis transfère les fichiers `deploy/` de ce commit.
4. Le script verrouille les déploiements, télécharge les trois images, enregistre leurs digests, valide Compose et sauvegarde PostgreSQL en format `pg_dump -Fc`.
5. Il recrée le conteneur de migration et vérifie son code de sortie, puis met à jour web et worker et attend leurs healthchecks pendant 180 secondes.
6. Il enregistre `current-release` uniquement après succès. Vérifier ensuite le domaine public, la connexion et les fonctions essentielles.

Le lancement manuel reste disponible pour une reprise : Actions → **Deploy production** → Run workflow, branche `main`, SHA complet d'un commit avec une CI réussie. Aucun lancement manuel n'est nécessaire pour un push sur `main`.

Releases : `releases/<SHA>/`. Sauvegardes : `backups/pre-<SHA>-<date UTC>.dump`. `previous-release` garde la référence de la précédente release réussie. Avant le premier déploiement CI, conserver l'ancien code et les références des images historiques : elles n'ont pas encore de manifeste CI.

## Incident et retour arrière

Un échec de sauvegarde ou de migration bloque la mise à jour applicative. Un échec des healthchecks laisse la CI en échec et conserve le marqueur de la dernière release réussie ; des conteneurs peuvent déjà avoir été remplacés. Inspecter l'état et les logs avec la configuration de la release tentée. Aucune restauration automatique de base n'est effectuée.

Pour revenir aux images d'une release réussie, vérifier d'abord la compatibilité de l'ancien code avec le schéma actuel, puis sur le serveur :

```bash
root=/opt/oim-madagascar
previous=$(cat "$root/previous-release")
release="$root/releases/$previous"
docker compose --project-name mdp --project-directory "$release/deploy" \
  --env-file "$root/deploy/.env" --env-file "$release/images.env" \
  -f "$release/deploy/docker-compose.prod.yml" \
  up -d --no-build --no-deps --wait --wait-timeout 180 web worker
```

Après vérification, mettre à jour les marqueurs manuellement. Si le schéma est incompatible, préparer une restauration avec arrêt des écritures et validation de la sauvegarde. La restauration peut perdre les écritures postérieures à la sauvegarde. Ne pas lancer `db:rollback` à l'aveugle.

## Réglages PostgreSQL et mémoire

Le service `db` démarre avec des réglages passés par `command:` et paramétrés dans `deploy/.env`. Ils ne s'appliquent qu'à la **recréation** du conteneur `db` (le pipeline ne le recrée pas) : `dc up -d --no-deps db` dans un créneau calme (coupure de quelques secondes, web et worker se reconnectent). `DB_MEM_LIMIT` reste à 512 Mo par défaut ; **recommandation : 1 à 2 Go** pour des volumes réels (décision de Fabrice, le serveur est partagé). Changer les valeurs ensemble :

| Variable | 512 Mo (défaut) | 1 Go | 2 Go |
|---|---|---|---|
| `PG_SHARED_BUFFERS` | 128MB | 256MB | 512MB |
| `PG_EFFECTIVE_CACHE_SIZE` | 384MB | 768MB | 1536MB |
| `PG_WORK_MEM` | 4MB | 8MB | 16MB |
| `PG_MAINTENANCE_WORK_MEM` | 64MB | 128MB | 256MB |

Fixes quelle que soit la taille : `PG_RANDOM_PAGE_COST=1.1` (disque SSD), `DB_SHM_SIZE=256m` (requêtes parallèles), `PG_STATEMENT_TIMEOUT=60s` et `PG_IDLE_IN_TRANSACTION_TIMEOUT=5min` (défauts du serveur, donc des requêtes web via PgBouncer), `PG_LOG_MIN_DURATION=1s` (requêtes lentes journalisées, jamais leurs paramètres). Le worker relève `statement_timeout` pour ses propres connexions (`WORKER_STATEMENT_TIMEOUT=30min`) ; les migrations ont `MIGRATION_LOCK_TIMEOUT=5s` et `MIGRATION_STATEMENT_TIMEOUT=15min` ; `pg_dump` lève les deux limites lui-même.

Worker : `NODE_OPTIONS=--max-old-space-size=$WORKER_MAX_OLD_SPACE_MB`, environ 75 % de `WORKER_MEM_LIMIT` (256m → 192, 512m → 384, 1g → 768). Les fichiers d'export à plat sont limités à `EXPORT_MAX_ROWS` lignes (200 000).

## Santé et supervision

Web : `/api/health` (base joignable). Worker : `/health` interne (base joignable en 2 s **et** pg-boss démarré, sinon 503 et conteneur `unhealthy`), détails JSON sur `/health/details` en boucle locale. Surveillance externe, signal de vie des sauvegardes et lecture des journaux : `docs/runbooks/supervision.md`. Sauvegarde quotidienne et test de restauration : `deploy/scripts/backup.sh`, `deploy/scripts/restore-test.sh` (`docs/runbooks/reprise-apres-sinistre.md`), testés par `node --test .github/scripts/backup.test.mjs`.

## Images, journaux et nettoyage

- **Images épinglées** : jamais `latest`. PgBouncer : `edoburu/pgbouncer:v1.23.1-p3` par défaut, **à vérifier** avant de recréer le service (`docker pull edoburu/pgbouncer:v1.23.1-p3` ; si l'étiquette n'existe pas, choisir la plus récente de la ligne `v1.23.x` sur Docker Hub). Le plus sûr est d'épingler l'image qui tourne déjà : `docker image inspect --format '{{index .RepoDigests 0}}' edoburu/pgbouncer:latest` puis `PGBOUNCER_IMAGE=edoburu/pgbouncer@sha256:…` dans `deploy/.env`. Le `.env` du serveur contient encore `PGBOUNCER_IMAGE=edoburu/pgbouncer:latest` (ancien `.env.example`) : le remplacer. PostGIS : `postgis/postgis:16-3.4` (mineures de sécurité incluses ; changement de majeure = procédure de mise à niveau, jamais par simple changement d'étiquette).
- **Journaux des conteneurs** : pilote `json-file`, 10 Mo × 5 fichiers par service (`LOG_MAX_SIZE`, `LOG_MAX_FILE`), appliqué à la recréation de chaque conteneur.
- **Images** : chaque déploiement télécharge trois images ; garder celles de `current-release` et `previous-release` (retour arrière). Mensuellement : `docker image prune -f` (images orphelines), puis supprimer les images `ghcr.io/care-business-consulting/oim-madagascar-*` dont le digest n'apparaît ni dans `releases/$(cat current-release)/images.env` ni dans `releases/$(cat previous-release)/images.env` (`docker image ls --digests`, puis `docker image rm <id>`). Ne jamais lancer `docker system prune -a` ni `docker volume prune` : le volume `pgdata` et les images d'autres piles du serveur partagé seraient touchés.
- **Releases** : garder les 10 répertoires `releases/<SHA>/` les plus récents, plus ceux de `current-release` et `previous-release` (ils contiennent les manifestes d'images et `deploy/` de la version).
- **Sauvegardes** : rétention automatique par `backup.sh` (14 quotidiennes, 5 pré-déploiement). Les anciens `backups/mdp-*.dump` de l'ancien cron sont à retirer à la main une fois la nouvelle chaîne vérifiée.

## Installation historique

Le 7 octobre 2026 : installation dans `/opt/oim-madagascar` à partir d'une archive, images construites sur place. Services : PostGIS 16, PgBouncer, migrations, web et worker. Apache et certbot assurent TLS ; modèle `deploy/apache/oim-madagascar.conf`, avec `X-Forwarded-Proto: https`. Limites mémoire par défaut : web 512 Mo, worker 256 Mo, db 512 Mo. Profil `bootstrap` réservé à la création du premier administrateur.

En-têtes de sécurité ajoutés après l'audit du 9 octobre : `deploy/apache/security-headers.conf`, inclus dans le vhost TLS via `/etc/apache2/mdp/security-headers.conf`, `mod_headers`, HSTS un an, `ServerTokens Prod` et `ServerSignature Off`. La CSP applicative est **appliquée** depuis novembre 2026 (ADR-0026 : nonce par requête posé par `apps/web/proxy.ts`) ; Apache ne doit émettre aucun en-tête `Content-Security-Policy*` (il écraserait ou doublerait celui de l'application). Repli en cas d'écran cassé : `CSP_REPORT_ONLY=true` dans `deploy/.env` puis `docker compose up -d web`, et surveiller `csp_violation` dans les journaux du conteneur `web`.

Instance de démonstration : `DEMO_MODE=true` dans `deploy/.env` affiche le badge de démonstration et des dates fixes pour les données synthétiques. Laisser `false` en production réelle. La mise à jour des jeux et comptes de démonstration reste une opération distincte : `DEMO_SEED=1 pnpm db:seed-demo` et `seed-demo-users.ts`, avec les mots de passe existants conservés.
