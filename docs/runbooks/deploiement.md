# Déploiement (livraison continue)

Exécutant : **automatique**, surveillé par **Saturin**. Référence technique détaillée du pipeline : `docs/ops/production-deployment.md` (écrit par Saturin, fait foi pour les scripts). Décision : ADR-0017.

## 0. Le principe à retenir

> **Fusionner sur `main` = mettre en production.** Chaque commit de `main` dont la CI réussit est déployé automatiquement sur https://oim-madagascar.carebusinessconsulting.com.

Chaîne : PR fusionnée → **CI** (contrôles, puis images `web`, `worker`, `tools` publiées sur GHCR avec l'étiquette `sha-<commit>`) → **Deploy production** (`.github/workflows/deploy.yml`, déclenché par la réussite de la CI) → sur le serveur, `deploy/scripts/deploy.sh` : verrou, téléchargement des images, **sauvegarde `pg_dump -Fc`**, migrations (échec = arrêt), redémarrage de `web` et `worker`, attente des sondes de santé (180 s), marqueurs `current-release` / `previous-release`.

Conséquences pour la revue :
- Une PR n'est fusionnée qu'avec l'accord de Fabrice, CI verte, revue de Saturin.
- Ce que la version demande à l'exploitation (nouvelle variable dans `deploy/.env`, script à relancer) est listé dans la rubrique **Exploitation** du `CHANGELOG.md`. **Les variables nouvelles doivent être ajoutées au serveur avant la fusion** ; les scripts de données se lancent après.

## 1. Avant de fusionner

1. Lire la rubrique « Exploitation » de la section concernée du `CHANGELOG.md`.
2. Ajouter sur le serveur les variables nouvelles dans `/opt/oim-madagascar/deploy/.env` (mode 600).
3. Si la PR contient une migration lourde ou risquée : prévenir les utilisateurs, choisir un créneau calme.

## 2. Pendant

GitHub › Actions : suivre **CI** puis **Deploy production** sur le commit fusionné. En cas d'échec :
- échec de sauvegarde ou de migration : rien n'est mis à jour côté application ; lire les journaux du job et du conteneur `migrate`. `canceling statement due to lock timeout` : la migration n'a pas obtenu son verrou en 5 s (`MIGRATION_LOCK_TIMEOUT`) parce qu'une longue transaction tenait la table (recalcul nocturne, export) ; rien n'a changé, relancer le déploiement (§4) un peu plus tard ;
- échec des sondes de santé : des conteneurs peuvent déjà être remplacés ; voir §5.

## 3. Après

1. Scripts de données demandés par le CHANGELOG, depuis le serveur, avec la release en cours :
   ```bash
   root=/opt/oim-madagascar; rel="$root/releases/$(cat $root/current-release)"
   dc() { docker compose --project-name mdp --project-directory "$rel/deploy" --env-file "$root/deploy/.env" --env-file "$rel/images.env" -f "$rel/deploy/docker-compose.prod.yml" "$@"; }
   dc run --rm -e DEMO_SEED=1 migrate pnpm db:seed-demo          # exemple : instance de démonstration
   ```
2. Recette rapide :
   - `curl -fsS https://oim-madagascar.carebusinessconsulting.com/api/health` ;
   - `curl -sI https://oim-madagascar.carebusinessconsulting.com/login` : `Strict-Transport-Security`, `Content-Security-Policy` contenant `'nonce-` et `'strict-dynamic'` (différent à chaque appel ; `Content-Security-Policy-Report-Only` seulement si `CSP_REPORT_ONLY=true`), pas de version dans `Server` ;
   - connexion avec un compte de chaque rôle, ouverture de chaque écran ;
   - Console › Connecteur KoBo et Journal d'ingestion sans nouvelle erreur ;
   - points spécifiques listés dans le CHANGELOG.
3. Consigner le résultat dans ClickUp (tâche de la version, liste `06`).

## 4. Relancer un déploiement

GitHub › Actions › **Deploy production** › *Run workflow* sur `main`, avec le SHA complet d'un commit de `main` dont la CI a réussi.

## 5. Revenir en arrière

Procédure exacte : `docs/ops/production-deployment.md`, « Incident et retour arrière » (redémarrage des images de `previous-release`). Si la version fautive contenait une migration incompatible avec l'ancien code : arrêt des écritures, restauration de la sauvegarde `backups/pre-<SHA>-<date>.dump` (voir `reprise-apres-sinistre.md`), en acceptant de perdre les écritures postérieures. Ne jamais lancer `db:rollback` à l'aveugle.

Le plus souvent, la bonne réponse est **une correction en avant** : PR de correctif, fusion, déploiement automatique.

## 6. Configuration (une fois, déjà faite le 13 oct. 2026)

Environnement GitHub `production` (secrets `DEPLOY_HOST`, `DEPLOY_USER`, `DEPLOY_SSH_KEY`, `DEPLOY_KNOWN_HOSTS`, variables `DEPLOY_PORT`, `DEPLOY_PATH`), packages GHCR liés au dépôt, compte serveur dédié. Détail : `docs/ops/production-deployment.md`. À faire encore : protection de `main` (PR obligatoire, contrôles requis, une approbation).

## 7. Apache (une fois)

Inclure `deploy/apache/security-headers.conf` dans le vhost TLS, `ServerTokens Prod`, `ServerSignature Off`, `a2enmod headers`, `apache2ctl configtest` puis `systemctl reload apache2`. Détails en tête de `deploy/apache/oim-madagascar.conf`.
