# Déploiement d'une version (serveur partagé)

Exécutant : **Saturin**. Accord préalable de Fabrice pour toute mise en production. Contexte : ADR-0007. Durée : 20 à 40 min.

Serveur : `/opt/oim-madagascar` (code), `/opt/oim-madagascar/deploy/.env` (secrets, mode 600, jamais dans le dépôt). Pile : `db`, `pgbouncer`, `migrate` (exécuté à chaque `up`), `web` (127.0.0.1:3210), `worker`. Apache de l'hôte en frontal.

Raccourci utilisé ci-dessous :

```bash
cd /opt/oim-madagascar/deploy
dc() { docker compose -f docker-compose.prod.yml --env-file .env "$@"; }
```

## 0. Avant

- La version est balisée (`docs/runbooks/publier-une-version.md`) et sa CI est verte.
- Lire la section de la version dans `CHANGELOG.md`, rubrique « Exploitation » : variables à ajouter, scripts à relancer, migrations.
- Prévenir les utilisateurs si une interruption est attendue (quelques secondes au redémarrage du web).

## 1. Sauvegarder (obligatoire)

```bash
mkdir -p /opt/oim-madagascar/backups && chmod 700 /opt/oim-madagascar/backups
dc exec -T db pg_dump -U mdp -Fc mdp > /opt/oim-madagascar/backups/mdp-$(date +%F-%H%M)-avant-vX.Y.Z.dump
ls -lh /opt/oim-madagascar/backups/ | tail -3          # le fichier ne doit pas être vide
cp .env /opt/oim-madagascar/backups/env-$(date +%F).bak && chmod 600 /opt/oim-madagascar/backups/env-*.bak
```

## 2. Récupérer le code de la version

Depuis un poste ayant le dépôt (ou par le workflow `deploy.yml`, voir §6) :

```bash
git fetch --tags origin && git archive --format=tar.gz -o mdp-vX.Y.Z.tar.gz vX.Y.Z
scp mdp-vX.Y.Z.tar.gz <serveur>:/tmp/
```

Sur le serveur :

```bash
cd /opt/oim-madagascar && tar xzf /tmp/mdp-vX.Y.Z.tar.gz   # deploy/.env n'est pas dans l'archive : il est conservé
```

## 3. Construire et démarrer

```bash
cd /opt/oim-madagascar/deploy
# variables nouvelles de la version : les ajouter à .env (voir CHANGELOG)
IMAGE_TAG=vX.Y.Z dc build
IMAGE_TAG=vX.Y.Z dc up -d               # migrate s'exécute avant web et worker
dc ps                                   # web et worker « healthy »
dc logs --tail=80 migrate web worker
sed -i 's/^IMAGE_TAG=.*/IMAGE_TAG=vX.Y.Z/' .env   # la version en ligne est notée dans .env
```

Puis les scripts demandés par le CHANGELOG, par exemple pour l'instance de démonstration :

```bash
dc run --rm -e DEMO_SEED=1 migrate pnpm db:seed-demo
```

## 4. Vérifier (recette rapide)

1. `curl -fsS https://oim-madagascar.carebusinessconsulting.com/api/health` répond.
2. `curl -sI https://oim-madagascar.carebusinessconsulting.com/login` : `Strict-Transport-Security`, `Content-Security-Policy-Report-Only`, pas de numéro de version dans `Server`.
3. Connexion avec un compte de chaque rôle ; ouvrir Tableau de bord, Points de suivi, Enquête santé, Validation, Rapports, Administration.
4. Console › Connecteur KoBo : état attendu ; Journal d'ingestion sans nouvelle erreur.
5. Points spécifiques listés dans le CHANGELOG de la version.

Consigner le résultat dans la tâche ClickUp du déploiement (capture de `dc ps` et du `curl -sI`).

## 5. Revenir en arrière

- **Sans migration dans la version** : `IMAGE_TAG=<version précédente> dc up -d` (les images précédentes restent sur le serveur), puis remettre `IMAGE_TAG` dans `.env`.
- **Avec migration** : arrêter `web` et `worker`, restaurer la sauvegarde du §1, puis démarrer la version précédente :
  ```bash
  dc stop web worker
  dc exec -T db pg_restore -U mdp -d mdp --clean --if-exists < /opt/oim-madagascar/backups/<fichier>.dump
  IMAGE_TAG=<version précédente> dc up -d
  ```
  (Les `.down.sql` existent, mais la restauration de la sauvegarde est la voie sûre en production.)

## 6. Déploiement automatique (GitHub Actions)

Le workflow `.github/workflows/deploy.yml` automatise les §1 à §3 sur le serveur par SSH, à partir d'une balise `vX.Y.Z`, avec **approbation manuelle** (environnement GitHub `production`). Il ne fait rien tant que les secrets ne sont pas configurés.

Mise en place (une fois, par Saturin) :

1. Sur le serveur : un utilisateur `deploy` membre du groupe `docker`, propriétaire de `/opt/oim-madagascar` (sauvegardes dans `/opt/oim-madagascar/backups`), clé SSH dédiée (ed25519) sans phrase de passe limitée à cet usage.
2. Dans GitHub › Settings › Environments : créer `production`, réviseur obligatoire Saturin (ou Fabrice).
3. Secrets de l'environnement `production` : `DEPLOY_HOST`, `DEPLOY_USER`, `DEPLOY_SSH_KEY` (clé privée), `DEPLOY_KNOWN_HOSTS` (sortie de `ssh-keyscan <hôte>`), et la variable `DEPLOY_PATH` (`/opt/oim-madagascar`).
4. Test : lancer le workflow à la main (*Run workflow*) avec une balise déjà en ligne.

Déclenchement : pousser une balise `v*` ou lancer le workflow à la main en indiquant la balise. La recette du §4 reste manuelle.

## 7. Configuration Apache (une fois)

Inclure `deploy/apache/security-headers.conf` dans le vhost TLS, `ServerTokens Prod`, `ServerSignature Off`, `a2enmod headers`, `apache2ctl configtest` puis `systemctl reload apache2`. Détails en tête de `deploy/apache/oim-madagascar.conf`.
