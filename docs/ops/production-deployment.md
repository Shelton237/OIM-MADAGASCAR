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

Créer l'environnement **production** dans Settings → Environments et restreindre ses branches à `main`. Des reviewers requis peuvent être ajoutés si le forfait le permet. Le déclenchement reste manuel sans reviewer.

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

1. Pousser sur `main` et attendre la réussite de **CI**, publication comprise.
2. Actions → **Deploy production** → Run workflow : sélectionner `main` et renseigner le SHA complet de 40 caractères.
3. Le workflow vérifie l'appartenance à `main` et une CI réussie issue d'un push ou d'un lancement manuel, puis transfère les fichiers `deploy/` de ce commit.
4. Le script verrouille les déploiements, télécharge les trois images, enregistre leurs digests, valide Compose et sauvegarde PostgreSQL en format `pg_dump -Fc`.
5. Il recrée le conteneur de migration et vérifie son code de sortie, puis met à jour web et worker et attend leurs healthchecks pendant 180 secondes.
6. Il enregistre `current-release` uniquement après succès. Vérifier ensuite le domaine public, la connexion et les fonctions essentielles.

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

## Installation historique

Le 7 octobre 2026 : installation dans `/opt/oim-madagascar` à partir d'une archive, images construites sur place. Services : PostGIS 16, PgBouncer, migrations, web et worker. Apache et certbot assurent TLS ; modèle `deploy/apache/oim-madagascar.conf`, avec `X-Forwarded-Proto: https`. Limites mémoire par défaut : web 512 Mo, worker 256 Mo, db 512 Mo. Profil `bootstrap` réservé à la création du premier administrateur.

En-têtes de sécurité ajoutés après l'audit du 9 octobre : `deploy/apache/security-headers.conf`, inclus dans le vhost TLS via `/etc/apache2/mdp/security-headers.conf`, `mod_headers`, HSTS un an, `ServerTokens Prod` et `ServerSignature Off`. La CSP applicative est en mode `Report-Only` ; vérifier les violations avant son activation stricte.

Instance de démonstration : `DEMO_MODE=true` dans `deploy/.env` affiche le badge de démonstration et des dates fixes pour les données synthétiques. Laisser `false` en production réelle. La mise à jour des jeux et comptes de démonstration reste une opération distincte : `DEMO_SEED=1 pnpm db:seed-demo` et `seed-demo-users.ts`, avec les mots de passe existants conservés.
