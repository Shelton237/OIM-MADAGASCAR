# ADR-0017 — Livraison continue : images GHCR et déploiement automatique de `main`

- Statut : accepté (mis en place par Saturin le 13 oct. 2026)
- Date : 2026-10-13

## Contexte
Le déploiement se faisait à la main : archive du dépôt, build des images sur le serveur partagé, `up -d` (ADR-0007). Lent, sans trace des images en ligne, retour arrière difficile.

## Décision
- La CI construit les images `web`, `worker` et `tools` et, sur `main`, les publie sur **GHCR** avec l'étiquette `sha-<commit>` (`.github/workflows/ci.yml`).
- Le workflow **Deploy production** (`.github/workflows/deploy.yml`) se déclenche à la réussite de la CI d'un push sur `main` (ou à la main avec un SHA validé) : transfert de `deploy/` du commit, puis `deploy/scripts/registry-deploy.sh` et `deploy/scripts/deploy.sh` sur le serveur — verrou, images par digest (manifeste `images.env`), sauvegarde `pg_dump -Fc`, migrations (échec = arrêt), redémarrage de `web` et `worker` avec attente des sondes de santé, marqueurs `current-release` et `previous-release`.
- Les secrets restent sur le serveur (`deploy/.env`) et dans l'environnement GitHub `production` ; le jeton GHCR est celui du job, transmis par l'entrée standard et jamais conservé.

## Conséquences
- **Fusionner sur `main` = mettre en production** : la revue (Saturin) et l'accord de Fabrice se donnent avant la fusion ; `main` doit être protégée (PR obligatoire, contrôles requis).
- Les variables nouvelles d'une version doivent être ajoutées au serveur avant la fusion (rubrique « Exploitation » du CHANGELOG).
- Pas de restauration automatique de la base : retour arrière applicatif par `previous-release`, restauration de base manuelle (`docs/ops/production-deployment.md`, `docs/runbooks/reprise-apres-sinistre.md`).
