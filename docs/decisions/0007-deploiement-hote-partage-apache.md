# ADR-0007 — Déploiement : Docker Compose sur hôte partagé, Apache en frontal

- Statut : accepté pour la démonstration ; à revoir pour la production OIM
- Date : 2026-10-07

## Contexte
Le plan initial prévoyait Caddy (TLS) et pgBackRest. Le serveur disponible est un hôte partagé où Apache 2.4 sert déjà d'autres sites.

## Décision
Pile `deploy/docker-compose.prod.yml` (db PostGIS, PgBouncer, migrate, web sur 127.0.0.1:3210, worker) dans `/opt/oim-madagascar`, images construites **sur le serveur** à partir d'une archive du dépôt ; Apache de l'hôte en frontal (vhost TLS Let's Encrypt, `X-Forwarded-Proto https`, en-têtes de `deploy/apache/security-headers.conf`). Secrets dans `deploy/.env` sur le serveur uniquement.

## Conséquences
- Point unique de panne ; sauvegardes à automatiser et restauration à tester (`docs/runbooks/reprise-apres-sinistre.md`).
- Déploiement manuel aujourd'hui ; workflow GitHub `deploy.yml` prêt à l'emploi dès que les secrets SSH sont configurés (`docs/runbooks/deploiement.md`).
- L'hébergement de la production OIM (pays, fournisseur, responsable du traitement) reste une décision ouverte (`docs/roadmap.md`).
