# Rapports programmés, diffusion par e-mail et copies PDF

**Qui** : l'analyste ou le chef de projet (droit `report:publish` sur le projet) programme et diffuse depuis l'écran Rapports ; l'exploitant (Saturin) active la messagerie et le service PDF sur le serveur ; la liste des destinataires et l'ouverture à des adresses extérieures à l'OIM sont validées par Fabrice avec l'OIM (CLAUDE.md §8).
**Référence** : ADR-0021, `docs/api/integrations.md` (« Scheduled reports and distribution », « Charts », « Template authoring »).

## 1. Ce que fait la plateforme

- Elle génère le rapport (le modèle Word du projet, et si demandé un second modèle Excel et une copie PDF) pour **la dernière période complète** (semaine, mois, trimestre ou année précédents) selon un calendrier, et/ou **pour la période d'un lot dès qu'il est publié**.
- Elle l'envoie par e-mail en pièces jointes, destinataires en **copie cachée**, avec la base des chiffres (« lots validés et publiés (N soumissions) ») et la date d'arrêt des données.
- Elle **n'envoie jamais** : des chiffres qui incluent des états provisoires ; une période dont un brouillon IA attend sa relecture ; un envoi automatique dont l'auteur n'a plus le droit de diffuser. L'envoi est alors « Retenu » avec son motif, et n'est pas renvoyé tout seul.
- Chaque envoi est tracé : table `report_deliveries` (historique dans l'écran) et journal d'audit (`report.delivery.request`, `report.delivery.sent`, `report.delivery.blocked`, `report.delivery.failed`, `report.distribution.update`).

## 2. Activer la messagerie (exploitant)

1. Renseigner dans le `.env` du serveur : `SMTP_HOST`, `SMTP_PORT` (587 ou 465), `SMTP_USER`, `SMTP_PASSWORD`. Ce sont les mêmes variables que les notifications.
2. Optionnel : `REPORT_MAIL_MAX_MB` (15 par défaut) = taille maximale des pièces jointes d'un e-mail. Vérifier la limite du serveur de messagerie (souvent 10 à 25 Mo) et rester en dessous.
3. Redéployer (`docs/runbooks/deploiement.md`). Le web et le worker lisent ces variables.
4. Contrôle : dans l'écran Rapports, « Programmer / Diffuser » ne doit plus afficher « L'envoi d'e-mails n'est pas configuré ».

## 3. Activer les copies PDF (exploitant, optionnel)

Le PDF est produit par le service **Gotenberg** (LibreOffice dans son propre conteneur, joignable seulement sur le réseau interne Docker).

1. Dans le `.env` du serveur : `COMPOSE_PROFILES=pdf` (ajouter `pdf` s'il y a déjà des profils, séparés par des virgules), `GOTENBERG_URL=http://gotenberg:3000`, et si besoin `GOTENBERG_MEM_LIMIT` (1g par défaut).
2. Redéployer. Vérifier : `docker compose -f deploy/docker-compose.prod.yml ps gotenberg` → `healthy`.
3. Contrôle : dans l'écran Rapports, « Exporter en PDF » produit un fichier PDF (et non plus l'impression du navigateur) ; la case « PDF » apparaît dans « Programmer / Diffuser ».
4. Désactiver : vider `GOTENBERG_URL` et retirer le profil `pdf`, redéployer. Les versions déjà produites gardent leur PDF ; un envoi programmé avec PDF échoue alors avec le motif « la copie PDF n'a pas pu être produite » : retirer le format PDF de la diffusion.

## 4. Programmer un bulletin (analyste, chef de projet)

1. Écran **Rapports**, choisir le round (la période sert à l'aperçu et aux envois manuels) avec **« Données validées uniquement »** : un rapport qui inclut des données provisoires ne peut pas être diffusé.
2. Cliquer **« Programmer / Diffuser »**.
3. Cocher **« Envois automatiques actifs »**, puis :
   - **« Selon un calendrier »** : fréquence (jour, semaine, mois), jour, heure d'envoi **en UTC** (Madagascar = UTC+3 : 06:00 UTC = 09:00 à Antananarivo), période couverte (semaine, mois, trimestre ou année précédents) ;
   - et/ou **« À chaque publication d'un lot »** : la période envoyée est celle du lot ; les lots publiés avant l'activation ne sont pas envoyés ; deux lots de la même période donnent un seul e-mail.
4. **Destinataires** : une adresse par ligne (ou séparées par des virgules), 50 au maximum. Adresses simples uniquement (`nom@domaine.org`).
5. **Pièces jointes** : Word, Excel (choisir le modèle Excel à utiliser), PDF (si le service est actif).
6. **Enregistrer**. Le prochain envoi programmé s'affiche.
7. **« Envoyer maintenant »** envoie la période affichée aux destinataires enregistrés (utile pour un premier test vers sa propre adresse).

Une période donnée n'est envoyée qu'une fois par déclencheur automatique ; « Envoyer maintenant » peut être répété.

## 5. Lire l'historique des envois

| Statut | Signification | Que faire |
|---|---|---|
| En attente / Génération | Le worker prépare les fichiers | Attendre (quelques secondes à quelques minutes) |
| Envoyé | E-mail accepté par le serveur de messagerie | Rien |
| Nouvel essai prévu | Le serveur a refusé temporairement ; nouvel essai après 1 puis 5 minutes | Rien ; au-delà de 3 essais : « Échec » |
| Retenu | Une règle de sécurité a bloqué l'envoi (motif affiché) | Données provisoires : attendre la validation. Brouillon IA : le relire (accepter, modifier ou rejeter), puis « Envoyer maintenant ». Droit retiré : la personne qui a programmé doit retrouver le droit, ou une autre personne enregistre à nouveau la diffusion |
| Échec | Génération impossible, PDF indisponible, messagerie non configurée, pièces jointes trop volumineuses | Corriger la cause (motif affiché), puis « Envoyer maintenant » |

## 6. Couleurs des graphiques

Les graphiques des fichiers (courbes, barres, secteurs) utilisent la palette du projet, `projects.settings.reports.charts` : `palette` (liste de couleurs `RRGGBB`), `text`, `grid`, `background`. Sans réglage, la palette par défaut commence par le bleu de la charte (`0033A0`). Le réglage se fait dans la configuration du projet (administrateur), il n'y a rien à changer dans le code.

## 7. Modèles sans développeur

Dans l'écran Rapports, **« Champs disponibles »** liste tous les champs du projet avec un bouton « Copier », propose **« Télécharger un modèle d'exemple »** (document Word contenant tous les champs, à mettre en forme puis à faire déposer par un administrateur) et **« Vérifier un modèle »** : le fichier est analysé sans être enregistré et les champs inconnus, graphiques mal écrits ou indicateurs absents du projet sont listés.
