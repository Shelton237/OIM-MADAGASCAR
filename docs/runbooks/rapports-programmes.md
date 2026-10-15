# Rapports programmés, diffusion par e-mail et copies PDF

**Qui** : l'analyste ou le chef de projet (droit `report:publish` sur le projet) programme et diffuse depuis l'écran Rapports ; l'exploitant (Saturin) active la messagerie et le service PDF sur le serveur ; la liste des destinataires et l'ouverture à des adresses extérieures à l'OIM sont validées par Fabrice avec l'OIM (CLAUDE.md §8).
**Référence** : ADR-0020, `docs/api/integrations.md` (« Scheduled reports and distribution », « Charts », « Template authoring »).

## 1. Ce que fait la plateforme

- Elle génère le rapport (le modèle du projet, Word ou PowerPoint, et si demandé un second modèle d'un autre format bureautique et une copie PDF) pour **la dernière période complète** (semaine, mois, trimestre ou année précédents) selon un calendrier, et/ou **pour la période d'un lot dès qu'il est publié**.
- Elle l'envoie par e-mail en pièces jointes, destinataires en **copie cachée**, avec la base des chiffres (« lots validés et publiés (N soumissions) ») et la date d'arrêt des données. Si les fichiers dépassent `REPORT_MAIL_ATTACH_MAX_MB` (8 Mo par défaut), l'e-mail contient à la place des **liens de téléchargement signés**, valables `REPORT_LINK_TTL_HOURS` heures (7 jours par défaut).
- Destinataires : des adresses e-mail et/ou des utilisateurs de la plateforme (ces derniers reçoivent le rapport tant qu'ils sont actifs et ont accès au projet).
- Elle **n'envoie jamais** : des chiffres qui incluent des états provisoires, sauf si la diffusion l'autorise explicitement (case « Autoriser la diffusion de données provisoires », journalisée ; l'e-mail porte alors un avertissement et le fichier la mention « Données provisoires ») ; une période dont un brouillon IA attend sa relecture ; un envoi automatique dont l'auteur n'a plus le droit de diffuser. L'envoi est alors « Retenu » avec son motif, et n'est pas renvoyé tout seul.
- Chaque envoi est tracé : table `report_deliveries` (historique dans l'écran) et journal d'audit (`report.delivery.request`, `report.delivery.sent`, `report.delivery.blocked`, `report.delivery.failed`, `report.distribution.update`).

## 2. Activer la messagerie (exploitant)

1. Renseigner dans le `.env` du serveur : `SMTP_HOST`, `SMTP_PORT` (587 ou 465), `SMTP_USER`, `SMTP_PASSWORD`. Ce sont les mêmes variables que les notifications.
2. Optionnel : `REPORT_MAIL_ATTACH_MAX_MB` (8 par défaut) = taille totale maximale des pièces jointes d'un e-mail ; au-delà, l'e-mail contient des liens signés (qui exigent `APP_BASE_URL` et `SECRET_KEY`, déjà présents). Rester sous la limite du serveur de messagerie (souvent 10 à 25 Mo). `REPORT_LINK_TTL_HOURS` (168 par défaut, 1 à 720) = durée de validité des liens. Changer `SECRET_KEY` révoque tous les liens déjà envoyés.
3. Redéployer (`docs/runbooks/deploiement.md`). Le web et le worker lisent ces variables.
4. Contrôle : dans l'écran Rapports, « Programmer / Diffuser » ne doit plus afficher « L'envoi d'e-mails n'est pas configuré ».

## 3. Activer les copies PDF (exploitant, optionnel)

Procédure complète : [configurer-pdf.md](configurer-pdf.md). En bref : profil Compose `pdf` et `PDF_CONVERTER_URL=http://gotenberg:3000`, puis redéployer. Désactiver : vider `PDF_CONVERTER_URL` ; un envoi programmé avec PDF échoue alors avec le motif « la copie PDF n'a pas pu être produite » : retirer le format PDF de la diffusion.

## 4. Programmer un bulletin (analyste, chef de projet)

1. Écran **Rapports**, choisir le round (la période sert à l'aperçu et aux envois manuels), de préférence avec **« Données validées uniquement »**. Un rapport qui inclut des données provisoires n'est diffusé que si l'on coche **« Autoriser la diffusion de données provisoires »** (choix journalisé ; à réserver à des destinataires internes, à valider avec l'OIM).
2. Cliquer **« Programmer / Diffuser »**.
3. Cocher **« Envois automatiques actifs »**, puis :
   - **« Selon un calendrier »** : fréquence (jour, semaine, mois), jour, heure d'envoi **en UTC** (Madagascar = UTC+3 : 06:00 UTC = 09:00 à Antananarivo), période couverte (semaine, mois, trimestre ou année précédents) ;
   - et/ou **« À chaque publication d'un lot »** : la période envoyée est celle du lot ; les lots publiés avant l'activation ne sont pas envoyés ; deux lots de la même période donnent un seul e-mail.
4. **Destinataires** : une adresse par ligne (ou séparées par des virgules), 50 au maximum. Adresses simples uniquement (`nom@domaine.org`). Des utilisateurs de la plateforme peuvent aussi être désignés par l'API (`recipientUserIds`) ; l'écran les compte et les conserve.
5. **Pièces jointes** : Word, Excel, PowerPoint (un seul format en plus de celui du rapport, avec le modèle de ce format à utiliser), PDF (si le service est actif ; une présentation est convertie comme un document).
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
| Échec | Génération impossible, PDF indisponible, messagerie non configurée, fichiers trop volumineux sans lien possible (`APP_BASE_URL` ou `SECRET_KEY` absent) | Corriger la cause (motif affiché), puis « Envoyer maintenant » |

## 6. Couleurs des graphiques

Les graphiques des fichiers (courbes, barres, secteurs) utilisent la palette du projet, `projects.settings.reports.charts` : `palette` (liste de couleurs `RRGGBB`), `text`, `grid`, `background`. Sans réglage, la palette par défaut commence par le bleu de la charte (`0033A0`). Le réglage se fait dans la configuration du projet (administrateur), il n'y a rien à changer dans le code.

## 7. Modèles sans développeur

Dans l'écran Rapports, **« Champs disponibles »** liste tous les champs du projet avec un bouton « Copier », propose **« Télécharger un modèle d'exemple »** (document Word contenant tous les champs) et **« Modèle d'exemple PowerPoint »** (présentation A4 portrait aux couleurs du projet, sans logo : couverture, chiffres clés, une forme par graphique, tableaux des points de suivi et des alertes), à mettre en forme puis à déposer (section « Déposer un modèle », administrateurs) et **« Vérifier un modèle »** : le fichier est analysé sans être enregistré et les champs inconnus, graphiques mal écrits ou indicateurs absents du projet sont listés.
