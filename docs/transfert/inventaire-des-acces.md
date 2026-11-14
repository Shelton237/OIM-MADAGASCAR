# Inventaire des accès à transférer

Liste de **ce qui** doit être transmis pour qu'une autre équipe exploite et fasse évoluer MDP. **Aucune valeur ne figure ici ni ailleurs dans le dépôt** (R-NF-10) : les secrets se remettent par une procédure séparée (gestionnaire de mots de passe partagé, ou fichier chiffré avec `age` remis en main propre et clé communiquée par un autre canal), puis **sont changés** par l'équipe qui reprend.

| Accès | Où il sert | Détenteur actuel | Comment le transférer | À changer après remise |
|---|---|---|---|---|
| Dépôt GitHub (rôle administrateur) | Code, pull requests, CI, protection de `main` | Care Business Consulting | Inviter le compte de l'équipe, puis transférer le dépôt ou l'organisation si prévu au contrat | Retirer les anciens administrateurs |
| Environnement GitHub `production` (secrets `DEPLOY_*`) | Déploiement automatique | Exploitant | Recréer les secrets avec une nouvelle clé SSH de déploiement | Oui (nouvelle clé) |
| Registre d'images GHCR | Images web, worker, tools | Organisation GitHub | Suit le dépôt | — |
| Serveur (SSH, administrateur) | Exploitation, sauvegardes | Exploitant | Comptes nominatifs, clés publiques de l'équipe | Oui (anciennes clés retirées) |
| `deploy/.env` du serveur | Toutes les variables de production | Exploitant | Copie chiffrée | `SECRET_KEY` : oui, mais en sachant que la changer ferme toutes les sessions et rend illisibles les secrets chiffrés en base (jetons KoBo, DHIS2, IA, à ressaisir ensuite : `docs/runbooks/reprise-apres-sinistre.md`) ; mots de passe de base et SMTP : oui |
| Base PostgreSQL (rôle défini par `POSTGRES_USER`) | Application, migrations | Exploitant | Dans `deploy/.env` | Oui |
| Clés `age` des sauvegardes | Lecture des copies hors serveur | Fabrice, Saturin | Ajouter la clé publique de l'équipe (`AGE_RECIPIENT`), garder l'ancienne le temps de la rétention | Oui, à l'échéance de la rétention |
| Stockage des sauvegardes (rclone) | Copies hors serveur | Exploitant | Identifiants du stockage | Oui |
| Compte de service KoboToolbox | Ingestion | OIM | Reste à l'OIM ; jeton saisi dans la console | Oui (nouveau jeton) |
| Compte de service DHIS2 | Export | Ministère de la Santé | Reste au ministère ; saisi dans la console | Selon le ministère |
| Clé du fournisseur d'IA | Rédaction assistée | Client | Saisie dans la console | Oui |
| Comptes UptimeRobot et healthchecks.io | Supervision | Exploitant | Ajouter l'équipe aux contacts d'alerte, puis transférer les comptes | Clés d'API : oui |
| Domaine et certificat TLS | Accès public | Hébergeur | Selon le contrat d'hébergement | — |
| Comptes de l'application (administrateur) | Administration | Client | Créer les comptes nominatifs de l'équipe | Désactiver les comptes de l'équipe d'origine |

Vérification : après la remise, l'équipe qui reprend change les secrets marqués « Oui » et le confirme par écrit ; l'équipe d'origine confirme la suppression de ses accès.
