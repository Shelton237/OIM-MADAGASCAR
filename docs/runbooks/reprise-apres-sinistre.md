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

## 2. Sauvegarde quotidienne : `deploy/scripts/backup.sh`

Le script (livré avec chaque release dans `releases/<SHA>/deploy/scripts/`) :

1. `pg_dump -Fc` dans le conteneur `db` en marche (trouvé par les étiquettes Compose du projet `mdp`) vers `backups/daily-<date UTC>.dump`, via un fichier `.partial` renommé seulement après contrôle de l'archive par `pg_restore --list` ;
2. si `RCLONE_REMOTE` est renseigné : copie **hors du serveur**, toujours **chiffrée** avec `age` pour `AGE_RECIPIENT` (clé publique, ou fichier de destinataires : au moins Fabrice et Saturin). Sans `AGE_RECIPIENT`, le script refuse : une sauvegarde en clair ne quitte jamais le serveur. Rétention distante facultative : `BACKUP_OFFSITE_KEEP_DAYS` ;
3. rétention locale : les **14** `daily-*.dump` les plus récents (`BACKUP_KEEP_DAILY`) et les **5** `pre-*.dump` les plus récents écrits par les déploiements (`BACKUP_KEEP_PRE`). Les autres fichiers (anciens `mdp-*.dump` du cron précédent) ne sont pas touchés : les supprimer à la main une fois la nouvelle chaîne vérifiée ;
4. si `BACKUP_HEARTBEAT_URL` est renseigné (URL `https` de type healthchecks.io) : signal `/start`, puis l'URL seule en cas de succès, `/fail` en cas d'échec. Le service de supervision alerte quand le signal n'arrive pas (`supervision.md`) ;
5. verrou `flock` (`.backup.lock`) : deux sauvegardes ne se chevauchent pas.

Réglages : variables d'environnement ou fichier `/opt/oim-madagascar/deploy/backup.env` (mode 600 ; seules les clés `AGE_RECIPIENT`, `RCLONE_REMOTE`, `BACKUP_HEARTBEAT_URL`, `BACKUP_KEEP_DAILY`, `BACKUP_KEEP_PRE`, `BACKUP_OFFSITE_KEEP_DAYS`, `COMPOSE_PROJECT` sont lues, le fichier n'est pas exécuté). Prérequis sur le serveur : `flock`, `curl`, et pour la copie distante `age` et `rclone` (remote configuré par Saturin, identifiants hors dépôt).

`/etc/cron.d/mdp-backup` (compte capable d'utiliser Docker, ici `root`) :

```cron
SHELL=/bin/bash
30 1 * * * root r=/opt/oim-madagascar; bash "$r/releases/$(cat $r/current-release)/deploy/scripts/backup.sh" "$r" >> /var/log/mdp-backup.log 2>&1
```

Le chemin passe par `current-release` : le script suit les mises à jour sans modifier le cron. Ajouter `/var/log/mdp-backup.log` à `logrotate`. Vérifier le premier passage : un fichier `backups/daily-*.dump` récent, « Backup completed » dans le journal, signal reçu par le service de supervision.

## 3. Test de restauration (trimestriel, obligatoire) : `deploy/scripts/restore-test.sh`

Une sauvegarde jamais restaurée n'est pas une sauvegarde.

```bash
r=/opt/oim-madagascar
bash "$r/releases/$(cat $r/current-release)/deploy/scripts/restore-test.sh" "$r"                      # dernière sauvegarde locale
AGE_IDENTITY=/chemin/cle-age.txt bash "$r/releases/$(cat $r/current-release)/deploy/scripts/restore-test.sh" "$r" /tmp/daily-<date>.dump.age   # copie distante rapatriée
```

Le script restaure dans une base temporaire `mdp_restore_test_<horodatage>` du conteneur `db` (jamais dans la base de production), affiche la durée et les comptages (version du schéma, soumissions, lots, agrégats, utilisateurs, dernier événement d'audit) à côté de ceux de la base vivante, puis supprime la base temporaire, même en cas d'échec. Une copie `.age` est déchiffrée dans un fichier temporaire supprimé à la fin. Prévoir l'espace disque d'une seconde copie de la base et un créneau calme (la restauration charge le serveur partagé).

Tester au moins une fois par trimestre **une copie distante** (rapatriée par `rclone copy`), pas seulement la copie locale : c'est elle qui sert en cas de perte du serveur.

Consigner date, fichier, taille, durée et comptages dans ClickUp (liste `06 — S5 · Recette, sécurité & déploiement`).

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
