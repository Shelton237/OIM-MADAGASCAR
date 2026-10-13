# Déploiement en production (historique et référence)

> **Procédure à suivre : `docs/runbooks/deploiement.md`** (déploiement, retour arrière, workflow automatique) et `docs/runbooks/reprise-apres-sinistre.md`. La première partie ci-dessous décrit le squelette initial (Caddy), remplacé par Apache de l'hôte (ADR-0007) ; la section « Déploiement réalisé » reste exacte.

Cible : `oim-madagascar.carebusinessconsulting.com`. Serveur de production partagé : ne rien déployer sans plan validé par l'utilisateur. Ce document décrit les fichiers ; il ne constitue pas une procédure exécutée.

## Fichiers

- `deploy/docker/web.Dockerfile` et `deploy/docker/worker.Dockerfile` : builds multi-étapes, utilisateur non root (uid 10001), HEALTHCHECK. Contexte de build : racine du dépôt.
- `deploy/docker-compose.prod.yml` : `db` (PostgreSQL 16 + PostGIS), `pgbouncer`, `migrate` (one-shot), `web` (réplicas), `worker` (réplicas pg-boss), `caddy` (TLS automatique).
- `deploy/caddy/Caddyfile` : TLS Let's Encrypt, répartition de charge entre les réplicas web par DNS Docker, health check `/api/health`, logs JSON.
- `deploy/.env.example` : modèle des variables. Copier en `deploy/.env` sur le serveur uniquement.

## Variables

Toute la configuration passe par l'environnement (R-NF-1/2). Les variables obligatoires sont marquées `:?` dans le compose : Compose refuse de démarrer si l'une manque. Les secrets (`POSTGRES_PASSWORD`, `SECRET_KEY`, `KOBO_API_TOKEN`, `KOBO_WEBHOOK_SECRET`, SMTP) sont fournis par l'utilisateur au moment du déploiement, jamais stockés dans le dépôt, les scripts ou les logs. `WEB_IMAGE`, `WORKER_IMAGE` et `MIGRATE_COMMAND` restent à définir.

## Architecture réseau

- Seul Caddy publie des ports (80 et 443). Réseau `backend` interne (db, pgbouncer, web, worker) ; réseau `frontend` pour Caddy et web.
- Le web passe par PgBouncer (mode transaction). Le worker et les migrations se connectent directement à PostgreSQL (pg-boss : LISTEN/NOTIFY).
- Prérequis DNS : l'enregistrement du domaine pointe vers le serveur ; ports 80/443 libres (à vérifier lors de l'audit, le serveur héberge déjà d'autres services : prévoir éventuellement `CADDY_HTTP_PORT`/`CADDY_HTTPS_PORT` différents derrière le proxy existant).

## Avant tout déploiement

1. Audit du serveur en lecture seule (ports, services, espace disque, Docker déjà présent ou non).
2. Plan écrit soumis à l'utilisateur ; utilisateur de déploiement et clé SSH dédiés ; identifiants fournis par l'utilisateur au moment voulu.
3. Images construites par la CI (`docker` job : sans push pour l'instant) et publiées dans un registre.

## Reste à faire côté devops

- Sauvegardes et restauration pgBackRest avec test de restauration (R-NF-3).
- Runbook d'exploitation (R-NF-24) : démarrage/arrêt, mise à jour, retour arrière, rotation des secrets, TLS.
- Logs structurés centralisés et rotation ; supervision des health checks.
- Registre d'images, versions, analyse de vulnérabilités ; job de déploiement manuel avec approbation.
- Définition de la commande de migration de production avec backend-core.
- Réplica de lecture PostgreSQL (option) et réglage PgBouncer.

## Déploiement réalisé sur le serveur partagé (7 oct. 2026)

- Emplacement : `/opt/oim-madagascar` (code extrait d'une archive du dépôt, images construites sur place avec `docker compose ... build`).
- Pile : `db` (PostGIS 16), `pgbouncer`, `migrate` (one-shot), `web` (127.0.0.1:3210), `worker`. Limites mémoire : web 512 Mo, worker 256 Mo, db 512 Mo.
- Point d'entrée public : Apache du serveur (vhosts `oim-madagascar` et `oim-madagascar-le-ssl`, certificat Let's Encrypt via certbot, renouvellement automatique). Modèle : `deploy/apache/oim-madagascar.conf` ; le vhost TLS doit envoyer `X-Forwarded-Proto "https"`.
- Secrets : `deploy/.env` sur le serveur uniquement (mode 600). Premier administrateur : profil `bootstrap` ; mot de passe initial dans `/opt/oim-madagascar/secrets/initial-admin-password`, à changer à la première connexion puis à supprimer.
- Mise à jour : envoyer une nouvelle archive, `docker compose -f docker-compose.prod.yml --env-file .env build`, puis `up -d`.
- En-têtes de sécurité (audit du 9 oct. 2026) : copier `deploy/apache/security-headers.conf` dans `/etc/apache2/mdp/`, l'inclure dans le vhost TLS (`Include /etc/apache2/mdp/security-headers.conf`, HSTS un an), activer `mod_headers`, régler `ServerTokens Prod` et `ServerSignature Off` dans `/etc/apache2/conf-available/security.conf`, puis `systemctl reload apache2`. L'application envoie elle-même une CSP en mode `Report-Only` : après une version sans violation dans la console, passer l'en-tête à `Content-Security-Policy` (`apps/web/next.config.ts`).
- Instance de démonstration : `DEMO_MODE=true` dans `deploy/.env` affiche le badge « Environnement de démonstration » (connexion et en-tête) et remplace les durées « il y a … » des données synthétiques par une date fixe. Laisser `false` en production réelle. Après mise à jour, relancer `DEMO_SEED=1 pnpm db:seed-demo` (historique des lots, libellés de période, destinataires des seuils) et `seed-demo-users.ts` (noms des comptes de démonstration, mots de passe inchangés).
