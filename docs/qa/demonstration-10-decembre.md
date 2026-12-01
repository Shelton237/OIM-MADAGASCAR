# Liste de contrôle de la démonstration du 10 décembre 2026

À dérouler à chaque répétition (3, 6 et 9 décembre) et le matin du 10. Une ligne non cochée la veille se traite avant de présenter, ou sort du déroulé. Chaque répétition laisse un compte rendu : ce qui a marché, ce qui a cassé, ce qui a été retiré.

Fil de la démonstration, celui des termes de référence : **collecter** (KoboToolbox) → **contrôler et synthétiser** (la plateforme) → **mettre à disposition du ministère** (DHIS2).

## 1. La veille

| # | Contrôle | Qui | Fait |
|---|---|---|---|
| 1 | Version déployée notée (commit de `main`), identique sur les serveurs utilisés | Exploitation | ☐ |
| 2 | Sauvegarde de la base faite et datée | Exploitation | ☐ |
| 3 | Comptes de présentation : un par rôle montré, mots de passe remis de la main à la main, connexion essayée | Exploitation | ☐ |
| 4 | Projet de la démonstration : fiches reçues, lots dans les états voulus (au moins un provisoire, un en revue, un publié) | Recette | ☐ |
| 5 | Indicateurs du projet créés ; l'accueil n'affiche aucun bloc vide | Recette | ☐ |
| 6 | Carte : limites affichées, points de suivi placés, aucun point à l'écart | Recette | ☐ |
| 7 | Quarantaine vide, ou les entrées restantes sont celles que l'on veut montrer | Recette | ☐ |
| 8 | Champs personnels exclus sur chaque formulaire, vérifiés dans « Configurer » | Recette | ☐ |
| 9 | Cible DHIS2 d'essai : connexion testée, un essai à blanc et un envoi réussis sur la période montrée | Exploitation | ☐ |
| 10 | Un rapport Word généré sur la période montrée, ouvert et relu | Recette | ☐ |
| 11 | Alertes : un SMS et un courriel de test reçus | Exploitation | ☐ |
| 12 | Téléphone de collecte chargé, KoboCollect configuré, une fiche d'essai envoyée et vue dans la plateforme | Recette | ☐ |
| 13 | Enregistrement vidéo du déroulé complet, en secours | Recette | ☐ |
| 14 | Aucune donnée réelle ni identité à l'écran ; onglets, notifications et messageries fermés | Présentateur | ☐ |

## 2. Le déroulé

Durée visée : 25 minutes, puis les questions. Un seul présentateur à l'écran, un second prêt à reprendre.

| Temps | Étape | Ce que l'on montre | Ce que l'auditoire doit retenir |
|---|---|---|---|
| 0-5 min | Le message, sans écran | Le besoin, ce que la solution change, ce que l'on attend de l'OIM | Trois phrases, pas une visite d'écrans |
| 5-8 | Collecter | Une fiche saisie sur le téléphone, envoyée | La collecte ne change pas : KoboToolbox reste l'entrée |
| 8-11 | Recevoir | Données › la fiche arrivée, son état, les champs personnels absents | Reçue en quelques secondes, sans identité stockée |
| 11-14 | Contrôler | Validation : un lot, un commentaire, le passage d'un état au suivant, l'historique | Rien ne part sans validation, tout est tracé |
| 14-18 | Synthétiser | Accueil : chiffres de la semaine, signal sanitaire, alerte ; Carte ; page d'un point de suivi | Une lecture en dix secondes pour un décideur |
| 18-21 | Rendre compte | Rapports : génération du rapport de la période, ouverture du Word | Le rapport sort des mêmes chiffres validés |
| 21-25 | Transmettre | Export sortant : essai à blanc, envoi, puis **la valeur relue dans DHIS2** | Le ministère reçoit des totaux validés, dans son outil |

## 3. Questions attendues, réponses prêtes

| Question | Réponse |
|---|---|
| Où sont hébergées les données ? | Sur notre serveur pour la phase d'essai. La solution s'installe telle quelle sur un serveur de l'OIM ou du ministère : le choix leur revient. |
| Et si le ministère conteste une donnée déjà transmise ? | On ne corrige pas dans DHIS2. On corrige à la source, la fiche repasse par la validation, et le total corrigé remplace l'ancien. La correction est tracée. |
| Les données individuelles partent-elles dans DHIS2 ? | Non. Seuls des totaux validés sont transmis ; les petits effectifs sont masqués. |
| Pourquoi pas le DHIS2 national aujourd'hui ? | L'accès n'est pas ouvert. La chaîne est validée sur notre DHIS2 d'essai ; le branchement se fait dès réception des accès et de la liste des données attendues. |
| Que faut-il de l'OIM ? | Le compte de service KoboToolbox, le fichier des lieux, l'accord sur les champs exclus, le protocole de partage, les seuils d'alerte écrits, un point focal par entité. |

## 4. Si quelque chose casse

| Panne | Repli |
|---|---|
| Réseau de la salle | Partage de connexion du téléphone, testé la veille ; sinon la vidéo |
| La fiche envoyée n'arrive pas | Montrer une fiche reçue plus tôt, lancer le rattrapage, poursuivre |
| DHIS2 d'essai indisponible | Montrer l'essai à blanc et le fichier produit, puis la vidéo de l'envoi |
| Un écran en erreur | Le quitter sans insister, noter l'heure, continuer le déroulé |

## 5. Ce que l'on ne montre pas

Ce qui n'a pas été vérifié à la dernière répétition. Les comptes d'administration, les secrets, les journaux techniques. Toute fonction hors des termes de référence.
