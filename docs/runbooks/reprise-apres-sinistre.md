# Reprise après sinistre

Exécutant : **Saturin**, avec Fabrice informé à chaque étape. Contexte : un seul serveur partagé (ADR-0007), donc un point unique de panne. Objectifs proposés (à valider avec l'OIM avant la production) : **perte de données maximale 24 h** (RPO), **remise en service 8 h ouvrées** (RTO).

## 1. Ce qui doit être sauvegardé

| Élément | Où | Fréquence | Remarque |
|---|---|---|---|
| Base PostgreSQL (`mdp`) | volume `pgdata` | quotidienne + automatiquement avant chaque déploiement (`backups/pre-<SHA>-<date>.dump`) | `pg_dump -Fc` ; contient données, agrégats, files, audit, modèles de rapport |
| Secrets | `deploy/.env` | à chaque changement | copie chiffrée hors serveur ; `SECRET_KEY` perdu = jeton KoBo illisible (à ressaisir) |
| Configuration Apache | vhosts `oim-madagascar*.conf`, `/etc/apache2/mdp/` | à chaque changement | |
| Code et images | GitHub (commits, balises `vX.Y.Z`) et GHCR (`sha-<commit>`) | — | rien à sauvegarder sur le serveur ; `releases/` garde les manifestes d'images |

Les soumissions restent aussi dans KoBo : après une perte, un **rattrapage complet** recharge l'historique (Console › Formulaires › Rattrapage complet). Ce qui n'existe que dans MDP : lots et leurs états, commentaires, audit, réglages, correspondances, alias de lieux, quarantaine résolue. C'est cela que la sauvegarde protège.

## 2. Sauvegarde quotidienne (à mettre en place)

`/etc/cron.d/mdp-backup` (exemple) :

```cron
30 1 * * * root cd /opt/oim-madagascar/deploy && docker compose -f docker-compose.prod.yml --env-file .env exec -T db pg_dump -U mdp -Fc mdp > /opt/oim-madagascar/backups/mdp-$(date +\%F).dump && find /opt/oim-madagascar/backups -name 'mdp-*.dump' -mtime +14 -delete
```

Puis copie **hors du serveur** (autre machine ou stockage du fournisseur), chiffrée (`age` ou `gpg`, clé détenue par Fabrice et Saturin). Une sauvegarde qui reste sur le serveur ne protège pas contre la perte du serveur.

## 3. Test de restauration (trimestriel, obligatoire)

Une sauvegarde jamais restaurée n'est pas une sauvegarde.

```bash
cd /opt/oim-madagascar/deploy
docker compose -f docker-compose.prod.yml --env-file .env exec -T db createdb -U mdp mdp_restore_test
docker compose -f docker-compose.prod.yml --env-file .env exec -T db pg_restore -U mdp -d mdp_restore_test < /opt/oim-madagascar/backups/<dernier>.dump
docker compose -f docker-compose.prod.yml --env-file .env exec -T db psql -U mdp -d mdp_restore_test -c "select count(*) from submissions; select count(*) from datasets; select max(occurred_at) from audit_events;"
docker compose -f docker-compose.prod.yml --env-file .env exec -T db dropdb -U mdp mdp_restore_test
```

Consigner date, taille, durée et comptages dans ClickUp (liste `06 — S5 · Recette, sécurité & déploiement`).

## 4. Scénarios

### Base corrompue ou mauvaise manipulation
Arrêter `web` et `worker`, restaurer la dernière sauvegarde saine (`docs/runbooks/deploiement.md` §5), redémarrer, lancer un rattrapage complet des formulaires pour récupérer les soumissions arrivées depuis.

### Perte du serveur
1. Nouveau serveur : Docker, Apache, certbot.
2. Restaurer `deploy/.env` depuis la copie chiffrée ; récupérer `deploy/` au commit de la dernière release réussie (`current-release`, ou dernier « Deploy production » réussi dans GitHub Actions) ; images sur GHCR (`sha-<commit>`).
3. Démarrer `db`, restaurer la sauvegarde, puis relancer **Deploy production** à la main sur ce commit (`deploiement.md` §4) après avoir mis à jour les secrets `DEPLOY_HOST` / `DEPLOY_KNOWN_HOSTS`.
4. Apache + certificat, DNS vers la nouvelle adresse.
5. Dans KoBo : vérifier que les REST Services pointent toujours vers la bonne URL ; lancer un rattrapage complet.
6. Recette (`deploiement.md` §4).

### Fuite ou soupçon de fuite d'un secret
| Secret | Action |
|---|---|
| Jeton KoBo | Le révoquer dans KoBo, en créer un, le saisir dans la console, tester |
| Secret du webhook | Console › Connecteur KoBo › Renouveler, puis mettre à jour l'en-tête dans chaque REST Service KoBo |
| `SECRET_KEY` | La changer invalide les sessions et rend le jeton KoBo chiffré illisible : ressaisir le jeton après le changement |
| Mot de passe PostgreSQL | Changer dans la base et dans `.env`, redémarrer |
| Compte utilisateur | Désactiver le compte (Administration › Utilisateurs), vérifier le journal d'audit |

Toute fuite touchant des données de l'OIM est signalée à Fabrice immédiatement, qui informe l'OIM.

## 5. Continuité humaine

Tout ce qu'il faut pour reprendre est dans le dépôt (`CLAUDE.md`, `docs/`). Hors dépôt et à tenir à jour par Fabrice : accès au serveur, au registre DNS, au compte GitHub de l'organisation, à ClickUp, et la copie chiffrée des secrets — au moins deux personnes doivent pouvoir y accéder.
