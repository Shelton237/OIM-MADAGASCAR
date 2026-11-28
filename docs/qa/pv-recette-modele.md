# Procès-verbal de recette — modèle

Modèle à copier en `docs/qa/pv-recette-<version>-<date>.md` pour chaque séance de recette avec l'OIM, puis à exporter signé (PDF) et à archiver hors dépôt avec ses annexes. Réponse à l'écart B12 de l'audit du 1er novembre 2026. Les cas ci-dessous s'exécutent sur l'**instance de démonstration** (données synthétiques, `docs/ops/demo-data.md`) avec les **quatre comptes de démonstration** (administrateur, chef de projet, analyste pays, validateur siège) ; les libellés d'écrans et de boutons sont ceux de l'interface en français (`apps/web/messages/`). Référence de couverture : `docs/qa/matrice-srs.md`.

Règles de la séance : un cas = un verdict (**Conforme**, **Non conforme**, **Non testable**) et, si besoin, une réserve numérotée (B = bloquante, NB = non bloquante). Un cas « Non testable » dit pourquoi (donnée OIM absente, environnement, temps). Les captures d'écran sont numérotées `C-<cas>` et jointes. Aucune donnée réelle n'est saisie pendant la séance.

---

## 1. En-tête

| Élément | Valeur |
|---|---|
| Projet | MDP — Mobility Data Platform (OIM Madagascar, programme DTM, Pandemic Fund) |
| Référence du cahier des charges | MDP-SRS-001 v0.1 (2 oct. 2026) |
| Version recettée | `X.Y.Z` (`CHANGELOG.md`), commit `<sha>` |
| Recette automatisée de référence | `docs/qa/recettes/<version>-<date>.md` (verdict, nombre de scénarios) |
| Environnement | Instance de démonstration `https://oim-madagascar.carebusinessconsulting.com`, `DEMO_MODE=true`, données synthétiques ; navigateurs utilisés : … |
| Date et lieu | … |
| Durée | … |

Participants (rôle, organisation ; les noms sont portés sur l'exemplaire signé) :

| Organisation | Rôle dans la recette |
|---|---|
| OIM Madagascar | Responsable métier (DTM), analyste, validateur ; point focal protection des données si disponible |
| OIM (siège / région) | Validateur siège ou régional, le cas échéant |
| CBC | Maître d'œuvre (Fabrice), présentation et consignation |
| Exploitation | Saturin : environnement, journaux, questions d'exploitation |

## 2. Périmètre

- **Inclus** : les processus métier des sections 4 à 12 ci-dessous, sur le projet de démonstration « Surveillance Mpox - points d'entrée (démo) ».
- **Exclus de cette séance** (à recetter quand l'OIM fournit l'élément, voir la matrice, statut « Livré, à valider par l'OIM ») : raccordement au compte KoBo réel (questions 1 à 3), connecteur DHIS2 sur l'instance de l'OIM (question 11), référentiel géographique et limites officiels (question 15), modèles et charte de l'OIM (questions 6 et 17), fournisseur d'identité (question 13), envoi d'e-mails si le SMTP de l'instance n'est pas configuré.
- **Préparation requise avant la séance** (à cocher) :
  - [ ] jeu de démonstration rafraîchi (`DEMO_SEED=1 pnpm db:seed-demo`) et au moins deux lots « Provisoire » et un lot « En revue » disponibles ;
  - [ ] quatre comptes de démonstration opérationnels, mots de passe remis de la main à la main ;
  - [ ] pour la section 6 (trois niveaux) : un projet de test configuré avec `levels: 3` et un compte **Validateur régional** (le projet de démonstration est à deux niveaux, ADR-0025) ; sinon la section est « Non testable » ;
  - [ ] SMTP configuré sur l'instance pour la section 10, ou section déclarée « Non testable » ;
  - [ ] un XLSForm de test (synthétique, `apps/worker/ingestion/test/fixtures/xlsform/fmr-synthetic.xlsx`) et un fichier GeoJSON de test disponibles sur le poste de démonstration.

## 3. Comptes utilisés

| Compte | Rôle | Projet |
|---|---|---|
| Administrateur de démonstration | Administrateur | Tous |
| Chef de projet de démonstration | Chef de projet | Surveillance Mpox (démo) |
| Analyste de démonstration | Analyste pays | Surveillance Mpox (démo) |
| Validateur de démonstration | Validateur siège | Tous les projets (lecture, commentaire, validation) |

---

## 4. Comptes et connexion

| N° | Cas (compte) | Attendu | Constaté | Verdict | Réserve |
|---|---|---|---|---|---|
| 4.1 | Ouvrir l'instance sans session (anonyme) | Redirection vers la page « Connexion » ; `/api/core/auth/me` répond 401 | | | |
| 4.2 | Connexion avec un mauvais mot de passe (analyste) | Un seul message générique, sans dire si le compte existe | | | |
| 4.3 | Connexion de l'analyste | Bandeau avec le projet « Surveillance Mpox - points d'entrée (démo) », mention « Environnement de démonstration », menu utilisateur avec « Rôle : Analyste pays » | | | |
| 4.4 | Menu utilisateur › « Se déconnecter » | Retour à la page de connexion ; le bouton Précédent du navigateur ne rouvre pas le tableau de bord | | | |
| 4.5 | Administrateur : Administration › Utilisateurs et rôles › « Créer un utilisateur » (adresse fictive), puis attribuer le rôle Analyste pays sur le projet démo | Mot de passe généré affiché une seule fois ; l'utilisateur apparaît avec son rôle ; Journal d'audit : « Création d'un utilisateur » et attribution de rôle avec l'acteur | | | |
| 4.6 | Administrateur : Administration › Paramètres › « Authentification et sessions » : lire la politique (longueur minimale 12, verrouillage 5 / 15 min, inactivité 30 min) ; modifier « Verrouillage après N échecs » à 3 puis remettre 5 | Chaque enregistrement est journalisé avec l'ancienne et la nouvelle valeur | | | |
| 4.7 | Verrouillage : 3 mauvais mots de passe sur le compte créé en 4.5 (avec la politique à 3) | 4e essai refusé même avec le bon mot de passe ; audit `auth.account_locked` | | | |
| 4.8 | Validateur siège : Menu utilisateur › « Sécurité du compte » › « Activer la vérification en deux étapes » : scanner le code avec une application d'authentification, saisir un code, conserver les codes de récupération | Activation confirmée, 10 codes affichés une seule fois ; déconnexion puis reconnexion : étape « Vérification en deux étapes » exigée, option « Se souvenir de cet appareil pendant 30 jours » | | | |
| 4.9 | Connexion avec un code de récupération, puis « Appareils mémorisés » | Le code n'est plus réutilisable ; l'appareil mémorisé est listé et révocable | | | |
| 4.10 | Administrateur : Utilisateurs et rôles › bouton « MFA » sur le validateur › « Réinitialiser la vérification en deux étapes » | Le validateur est déconnecté partout, doit réactiver le second facteur ; audit `user.mfa_reset` | | | |
| 4.11 | Analyste : ouvrir `/admin/users` et appeler `POST /api/ingestion/forms/import-xlsform` (outil réseau du navigateur) | Page « Accès refusé » et réponse 403 : le contrôle est serveur | | | |

## 5. KoBo, XLSForm et référentiel géographique

| N° | Cas (compte) | Attendu | Constaté | Verdict | Réserve |
|---|---|---|---|---|---|
| 5.1 | Administrateur : Administration › Connecteur KoBo | État « Non configuré » ou « À tester » ; champs « Serveur » (aide : kf.kobotoolbox.org, eu.kobotoolbox.org ou instance propre) et « Jeton de service » ; aucun jeton réaffiché en clair | | | |
| 5.2 | « Générer le secret » du webhook | Secret affiché une seule fois ; URL du REST Service KoBo et en-tête `x-mdp-webhook-secret` affichés pour copie | | | |
| 5.3 | Administration › Formulaires KoBo › « Importer un XLSForm » avec `fmr-synthetic.xlsx` | Formulaire créé, étiquette « Hors ligne », version v1 et nombre de champs ; encadré « listes de choix à compléter depuis KoBo » ; correspondance des champs proposée et appliquée (date, site, région/district/commune, GPS arrondi, effectifs) | | | |
| 5.4 | Choisir le formulaire importé, onglet « Correspondance des champs » : lire les « champs personnels exclus » | Nom et téléphone de l'enquêteur et remarques libres cochés par défaut ; avertissement « exclusion définitive, le retraitement ne restaure pas » | | | |
| 5.5 | Réimporter le même fichier | Message « Le fichier est identique à la version déjà enregistrée de … » ; aucune nouvelle version, configuration inchangée | | | |
| 5.6 | Associer le formulaire importé au projet démo (« Projet du formulaire … ») puis le dissocier | Modification journalisée ; le chef de projet voit le formulaire dans sa liste quand il est associé | | | |
| 5.7 | Administration › Référentiel géographique › « Couverture » | Niveaux, nombre d'unités, unités sans code et sans limite ; sites : 4 points de Mahajanga avec coordonnées | | | |
| 5.8 | « Lieux non résolus » : résoudre un des 3 libellés en quarantaine (« Rechercher une unité », « Enregistrer la correspondance ») | Message « N enregistrements réintégrés » ; le libellé devient une variante de nom ; le compteur « à résoudre » baisse | | | |
| 5.9 | « Import du référentiel » › unités : importer un CSV de test en « Vérifier (essai à blanc) » | Compte des lignes créées / mises à jour / refusées sans rien écrire ; puis import réel avec les mêmes compteurs | | | |
| 5.10 | « Importer les limites » avec un GeoJSON de test (source et millésime renseignés) | Jeu de limites listé avec « Limites : {source}, {vintage} » ; sites rattachés automatiquement. **Constater que la carte du tableau de bord n'utilise pas ces limites** (écart R-GEO-4 / R-MP-1 de la matrice) | | | |
| 5.11 | Administration › Connecteur KoBo › « Journal d'ingestion », filtre « Échecs seulement » | Journal lisible, aucune charge utile ni donnée personnelle affichée | | | |
| 5.12 | Analyste : Données › onglet « Soumissions » : filtrer par formulaire, point de suivi et statut ; trier par référence ; « Consulter » une soumission | Soumissions du projet et de la période avec leur état de réception (reçue, à examiner, lieu non résolu, doublon suspecté, erreur de traitement) ; le détail ne montre aucune réponse ni nom d'enquêteur ; les quatre tuiles ne changent pas avec les filtres de la liste | | | |
| 5.13 | Administrateur : Administration › Formulaires KoBo › un formulaire associé à un projet › onglet « Utilisation des données » | Pour chaque question lue : les indicateurs du projet qui la lisent et les vues qui les affichent ; rien n'est déduit d'un nom | | | |
| 5.14 | Administrateur : Administration › Formulaires KoBo › carte « Indicateurs du projet » : choisir un projet dont les formulaires FMR et FMS sont associés et rattachés à KoBo, puis « Créer les indicateurs » ; recommencer une seconde fois | Formulaires reconnus affichés par questionnaire ; résultat : nombre d'indicateurs créés, déjà présents, non créés avec la raison (question absente) ; à la seconde fois, 0 créé et rien de modifié ; journal d'audit : une ligne par indicateur créé ; un formulaire « Hors ligne » bloque le bouton avec l'explication |  |  |  |

## 6. Validation (deux niveaux sur la démo ; trois niveaux sur le projet préparé)

| N° | Cas (compte) | Attendu | Constaté | Verdict | Réserve |
|---|---|---|---|---|---|
| 6.1 | Analyste : Validation des données › « Lots de données » | Lots de la démo avec état, période, nombre d'enregistrements, dernière action ; filtre par état | | | |
| 6.2 | Analyste : ouvrir un lot « Provisoire » › onglet « Enregistrements » | Colonnes métier (date, point, direction, origine, destination, indicateurs de qualité), aucune identité de répondant ; filtre « anomalies » | | | |
| 6.3 | Analyste : « Commenter » un enregistrement avec un champ, puis commentaire au niveau du lot dans « Échanges » | Fils créés, attribués à l'analyste, horodatés | | | |
| 6.4 | Analyste : « Soumettre au siège » | Lot « En revue » ; toast « Lot soumis au siège » ; onglet « Historique » : transition avec l'acteur | | | |
| 6.5 | Chef de projet : Validation | Le lot « En revue » n'est **pas** visible (règle de visibilité des états, SRS 6.2) ; les lots validés et publiés le sont | | | |
| 6.6 | Validateur siège : ouvrir le lot, « Répondre » au fil de l'analyste, « Marquer comme résolu » | Réponse attribuée au validateur ; fil résolu ; compteur « N fils résolus » | | | |
| 6.7 | Validateur siège : « Rejeter » sans motif, puis avec motif | Sans motif : refus avec message ; avec motif : lot « Rejeté », motif dans l'Historique | | | |
| 6.8 | Analyste : « Remettre en provisoire » puis « Soumettre au siège » ; validateur : « Valider le lot » (dialogue de confirmation) | Lot « Validé », toast « Lot validé », empreinte de composition et « gelé » visibles dans le détail ; Historique complet | | | |
| 6.9 | Analyste : tenter de valider lui-même un autre lot « En revue » (bouton absent ; appel API `POST /datasets/:id/transitions` à `validated`) | Aucun bouton ; API : 403 | | | |
| 6.10 | Chef de projet : « Publier » le lot validé | Lot « Publié », toast « Lot publié » ; « Exportable (états configurés pour l'export) » affiché | | | |
| 6.11 | Validateur siège : « Rouvrir pour correction » sur le lot publié, avec motif | Retour « En revue », motif et acteur dans l'Historique (R-VW-5) | | | |
| 6.12 | Analyste : Validation › « Regroupement en lots » : lire la règle (semaine, par formulaire), « Regrouper maintenant » | Résultat affiché (candidats, lots créés) ; règle modifiable seulement par le chef de projet (« Modifier la règle ») | | | |
| 6.13 | Administrateur : Administration › Paramètres › « Avertissement de données provisoires » : modifier le texte FR ; analyste : tableau de bord | Le bandeau porte le nouveau texte | | | |
| 6.14 | **Trois niveaux** (projet préparé) : analyste A « Soumettre au siège » ; analyste A tente l'étape suivante | Message « Vous avez soumis ce lot : un autre membre de l'équipe doit effectuer l'étape suivante (règle des quatre yeux) », aucune action proposée | | | |
| 6.15 | Analyste B ou validateur siège : « Transmettre au niveau régional » ; validateur régional : « Valider le lot » ; chef de projet : « Publier » | États « En validation régionale » puis « Validé » puis « Publié » ; notifications « Lot en attente de validation régionale » selon préférences | | | |
| 6.16 | Mode Data Validator (si configuré `regional.mode = external`) : validateur siège : « Exporter pour la validation régionale », puis « Enregistrer la décision régionale » avec une référence externe | Fichier Excel sans donnée personnelle ; décision et référence dans l'Historique | | | |
| 6.17 | Rapports sur le projet à trois niveaux : « Exporter en Word » sur une période contenant un lot non validé | Refus avec le message « Ce projet exige des données validées pour les rapports : … » (analyse après validation) | | | |
| 6.18 | Validateur siège : Validation des données, écran large | Sept compteurs d'état sur une ligne ; lots à gauche, lot choisi à droite ; en tête du lot son état puis Projet / Période / Soumissions ; onglets Enregistrements, Échanges, Historique ; sous « Actions disponibles selon votre rôle », seulement les actions que son rôle autorise sur cet état | | | |

## 7. Indicateurs : tableau de bord, Points de suivi (FMR), Enquête santé (FMS)

| N° | Cas (compte) | Attendu | Constaté | Verdict | Réserve |
|---|---|---|---|---|---|
| 7.1 | Analyste : Tableau de bord | Chiffres clés de la démo (voyageurs observés 34 546, entrées 24 006, sorties 10 540, entretiens 2 709 lorsque toutes les données sont incluses), « Données au {date} » et « {percent} de données provisoires » sur chaque widget | | | |
| 7.2 | Cocher « Données validées et publiées uniquement » | Les chiffres baissent (10 lots sur 14), la part provisoire passe à 0 % | | | |
| 7.3 | Menu d'un widget (« Actions du widget ») › « Voir les données sous-jacentes » | Lignes agrégées par jour, mention « Aucune réponse individuelle n'est affichée » | | | |
| 7.4 | Même menu › « Exporter en CSV » et « Exporter en XLSX » | Fichiers téléchargés ; onglet « Info » du XLSX avec date et part provisoire ; Journal d'audit : `analytics.export` | | | |
| 7.5 | « Nouveau tableau de bord » › « Ajouter un widget » (un de chaque type : chiffre clé, série temporelle, barres, barres empilées, secteurs / anneau, jauge, tableau de données, carte, texte) › « Enregistrer le tableau de bord » en visibilité projet | Enregistré ; le chef de projet le voit dans la liste | | | |
| 7.6 | Sur un widget : « Ajouter un filtre de champ » sur une question du formulaire, et une période locale différente du filtre global | Valeur recalculée ; mention « Filtres locaux : … » | | | |
| 7.7 | Tableau par défaut : retirer un widget, enregistrer, puis « Réinitialiser » | Composition d'origine (18 widgets) restaurée | | | |
| 7.8 | Points de suivi des flux : changer de point (Aéroport, Parcage Aranta, Port Be, Quai Orange) | « Indicateurs clés - {site} », « Total des entrées » égal à la valeur de l'API `GET /api/analytics/sites/:id/kpis` ; tableaux « Origine des flux », « Destination des flux », « Direction, profil, transport » avec parts et effectifs | | | |
| 7.9 | Enquête individuelle - profil santé | Nombre de répondants (2 709 toutes données), filtre par point, 14 questions avec parts, petits effectifs masqués « < 5 » | | | |
| 7.10 | Administration › Seuils d'alerte (chef de projet) : « Ajouter un seuil » relatif (+50 % sur 7 jours, évalué par point) puis absolu ; « Modifier » ; « Désactiver » ; « Supprimer » | Chaque action journalisée avec ancienne et nouvelle valeur (Journal d'audit, catégorie « Alertes et seuils ») | | | |
| 7.11 | « Historique des alertes » : « Prendre en compte » une des 2 alertes ouvertes de la démo | Statut « Prise en compte » avec acteur et heure ; bandeau « Alertes récentes » mis à jour | | | |
| 7.12 | Analyste : Flux et analyses | Passages observés, entrées et sorties égaux aux chiffres clés du tableau de bord sur la même période ; graphique par semaine ; modes de transport ; un point de suivi par ligne avec sa part ; un chiffre sous le seuil de confidentialité est affiché masqué, et le total l'est aussi s'il permettait de le retrouver | | | |
| 7.13 | Tableau de bord avec plusieurs blocs dont un entièrement provisoire | Bandeau « Jusqu'à … des soumissions d'un bloc de cette vue ne sont pas encore validées » | | | |

## 8. Carte interactive

| N° | Cas (compte) | Attendu | Constaté | Verdict | Réserve |
|---|---|---|---|---|---|
| 8.1 | Analyste : carte du tableau de bord, lecture « Points actifs » | Choroplèthe des régions, légende à 5 classes, 4 symboles proportionnels à Mahajanga, contexte géographique | | | |
| 8.2 | « Niveau » : région → district → commune | District disponible ; **commune marquée « (indisponible) » sur la démo** (réserve attendue, matrice R-MP-1) | | | |
| 8.3 | Lectures « Origines », « Destinations », « Entrées-Sorties » | Arcs origine-destination, infobulle chiffrée avec variation ; survol d'une région : flux mis en avant | | | |
| 8.4 | Lecture « Alertes » | Halo sur le point en alerte ; cohérent avec « Alertes récentes » | | | |
| 8.5 | Cliquer sur un district puis sur un point | Panneau latéral : tendance, dernières observations, nombre d'enregistrements, répartition par état, « Dernière mise à jour : … », statut actif / silencieux du point | | | |
| 8.6 | Curseur temporel : pas « semaine », « Rejouer la période », « Pause » | Animation des couleurs sans saut d'échelle ; marqueurs d'alerte sur l'histogramme | | | |
| 8.7 | « Zoom avant », « Zoom arrière », « Réinitialiser la vue », « Plein écran », « Exporter la vue en PNG » | Les cinq commandes fonctionnent ; le PNG contient carte et légende | | | |
| 8.8 | Onglet réseau du navigateur pendant 8.1 à 8.7 | Aucune requête vers un domaine tiers (tuiles, polices) | | | |
| 8.9 | Vue « tableau » de la carte (repli sans WebGL) et navigation au clavier | Mêmes valeurs que la carte ; focus visible | | | |
| 8.10 | Carte de mobilité : filtre « Site », deux dates dans le round, liste « Moyen de transport (flux) » | Les flux se limitent au point choisi et à la période ; sur la démo la liste des moyens de transport est désactivée avec la raison (le registre des flux ne relève pas le transport) | | | |

## 9. Rapports, export et PowerPoint

| N° | Cas (compte) | Attendu | Constaté | Verdict | Réserve |
|---|---|---|---|---|---|
| 9.1 | Analyste : Rapports › « Champs disponibles pour les modèles » | Catalogue des balises par groupe ; téléchargement des modèles d'exemple Word et PowerPoint (fichiers Office valides) | | | |
| 9.2 | « Vérifier un modèle » avec le modèle d'exemple PowerPoint | Résultat « ok », aucune balise inconnue | | | |
| 9.3 | Administrateur : « Déposer un modèle » (Word, Excel ou PowerPoint) | Modèle listé avec sa version et ses champs ; audit `report_template.upload` | | | |
| 9.4 | Analyste : « Exporter en Word » sur le modèle de démo, période 2 mars - 2 juin 2026, « Données validées uniquement » | « Génération en cours… » puis « Rapport prêt » ; « Versions générées » : ligne « Base : lots validés et publiés (X soumissions) », téléchargement ; chiffres cohérents avec le tableau de bord filtré validé | | | |
| 9.5 | Même rapport avec « Inclure les données provisoires » | Mention « Brouillon » / « Données provisoires » annoncée et présente dans le fichier ; « {percent} de données provisoires » dans la liste des versions | | | |
| 9.6 | Générer deux fois le même rapport (mêmes paramètres) | Même empreinte SHA-256 dans « Versions générées » (R-RP-3) | | | |
| 9.7 | « Exporter en PowerPoint » avec le modèle d'exemple déposé en 9.3, données provisoires incluses | Diapositives remplies, graphiques natifs modifiables, tampon « BROUILLON - données provisoires, non validées » sur chaque diapositive | | | |
| 9.8 | « Exporter en Excel » | Onglets remplis ; cellule numérique pour les balises `.raw` | | | |
| 9.9 | Carte IA du rapport (si un fournisseur est configuré) : « Voir la charge utile » | Agrégats seulement, aucune donnée individuelle ; sans fournisseur : « Désactivée pour ce projet » et commutateur inactif | | | |
| 9.10 | Chef de projet : « Programmer et diffuser le rapport » : destinataire fictif, « Enregistrer », puis « Envoyer maintenant » | Diffusion enregistrée ; sans SMTP : refus « l'envoi d'e-mails n'est pas configuré » ; avec SMTP : e-mail reçu avec la pièce jointe ou le lien signé | | | |
| 9.11 | Administrateur : Administration › Export sortant : cible « fichier plat » (CSV), « Correspondance des indicateurs » › « Ajouter une correspondance », « Lancer un envoi » en « Essai à blanc » sur une période contenant un lot provisoire | Charge utile visible, états hors validé/publié exclus (compteur), fichier téléchargeable, aucune transmission ; audit `export.dry_run.request` | | | |
| 9.12 | Cible DHIS2 (sans instance) : créer la cible, lire « Instance de test en attente », « Envoi réel indisponible : instance non validée » | Les envois réels restent désactivés ; secret affiché par ses 4 derniers caractères seulement | | | |
| 9.13 | Analyste : Rapports, round choisi : « Section suivante », « Aperçu complet », « Voir la validation » | La période du round s'affiche à côté du round ; l'aperçu passe d'une section à l'autre, puis montre toutes les sections à la suite ; le lien ouvre l'écran Validation des données | | | |

## 10. Notifications

| N° | Cas (compte) | Attendu | Constaté | Verdict | Réserve |
|---|---|---|---|---|---|
| 10.1 | Validateur siège : Menu utilisateur › « Mes notifications » | Matrice événement × canal (e-mail actif par défaut ; SMS et WhatsApp à activer avec numéro vérifié), résumé horaire / quotidien ; « Préférences enregistrées » | | | |
| 10.2 | Analyste : « Soumettre au siège » un lot | Avec SMTP : e-mail « Lot à relire » reçu par le validateur ; Administration › Notifications › « Journal des envois » : ligne « envoyé », sans contenu ni adresse | | | |
| 10.3 | Validateur : commentaire sur le lot ; analyste : « Valider »/« Rejeter » par le validateur | E-mails « Nouveau commentaire », « Lot validé » / « Lot rejeté » aux bons rôles ; l'auteur de l'action n'est jamais prévenu | | | |
| 10.4 | Administrateur : Administration › Notifications › « M'envoyer un e-mail de test » | « Message de test en file » puis réception | | | |
| 10.5 | « Ajouter un canal » : lire les fournisseurs proposés (Teams, webhook, Twilio, HTTP JSON, Meta WhatsApp) sans en activer | Activation refusée sans secrets (« Secrets à saisir ») ; aucun canal actif par défaut | | | |
| 10.6 | Lien d'accusé de réception d'une alerte reçu par e-mail (`/a/<jeton>`) | Page « Accuser réception d'une alerte » ; usage unique ; une simple ouverture n'acquitte pas | | | |

## 11. Exploitation, sécurité et données personnelles

| N° | Cas (compte / exécutant) | Attendu | Constaté | Verdict | Réserve |
|---|---|---|---|---|---|
| 11.1 | Saturin : `curl -sI https://<instance>/login` | En-têtes `Strict-Transport-Security`, `Content-Security-Policy` avec `nonce-`, `X-Frame-Options`, pas de version de serveur | | | |
| 11.2 | `curl https://<instance>/api/health` | `{ "status": "ok", "checks": { "database": "up" } }` | | | |
| 11.3 | Administrateur : Administration › Journal d'audit : filtres, « Voir le détail », « Exporter le journal (CSV) » | Événements lisibles, anciennes et nouvelles valeurs, aucun secret ; export téléchargé et lui-même journalisé « Export du journal d'audit » | | | |
| 11.4 | Saturin : tentative `DELETE FROM audit_events` sur la base (hors production, base de recette) | Refus SQLSTATE 23001 | | | |
| 11.5 | Administrateur : Administration › Paramètres › « Conservation des données personnelles » | Bannière « Politique par défaut, à valider par le responsable des données » tant qu'aucune politique n'est enregistrée ; durées par défaut (180 j, 24 mois, 365 j, 90 j) ; enregistrer une politique : bannière retirée, audit | | | |
| 11.6 | Point focal protection des données : relire la liste des champs exclus des formulaires FMR / FMS (cas 5.4) et `docs/runbooks/suppression-et-droit-acces.md` | Avis écrit (approbation ou demandes) consigné en réserve | | | |
| 11.7 | Saturin : présenter la dernière sauvegarde (`backup.sh`) et le dernier test de restauration (`restore-test.sh`) | Date, taille, résultat ; absence de test de restauration = réserve | | | |
| 11.8 | Saturin : rapport du test de charge (`docs/runbooks/test-de-charge.md`, 50 utilisateurs) | p95 < 3 s par scénario ; absence de rapport = réserve non bloquante tant que l'hébergement n'est pas choisi | | | |
| 11.9 | Depuis un poste sur une connexion bridée à 4 Mbit/s : ouvrir le tableau de bord | Affichage complet en moins de 3 s après la connexion (R-NF-6) ; temps mesuré consigné | | | |
| 11.10 | Artefact `license-report` de la CI du commit recetté | Aucune licence copyleft ; inventaire joint au PV | | | |

## 12. Expérience utilisateur, langues et accessibilité

| N° | Cas (compte) | Attendu | Constaté | Verdict | Réserve |
|---|---|---|---|---|---|
| 12.1 | Menu utilisateur › « Langue » › English, puis retour en français | Tous les libellés, dates (« 2 Mar 2026 ») et nombres (« 24,006 ») changent ; la langue est conservée après rechargement | | | |
| 12.2 | « Basculer le thème » (sombre) puis recharger | Thème conservé ; contrastes lisibles sur la carte et les graphiques | | | |
| 12.3 | Navigation au clavier depuis la page de connexion : « Aller au contenu », navigation principale, carte, boutons d'action | Focus toujours visible ; aucun piège de focus dans les dialogues | | | |
| 12.4 | Largeur 360 px (outils du navigateur) sur tableau de bord, Points de suivi, Validation, Rapports | Aucun défilement horizontal ; barre de navigation basse et panneau « Contexte » | | | |
| 12.5 | Écran 1366×768 et tablette | Aucun chevauchement ; carte et graphiques lisibles | | | |
| 12.6 | Firefox et Edge (versions courantes) : parcours 4.3, 7.1, 8.1, 6.1, 9.4 | Même comportement que Chrome ; écarts consignés (matrice R-NF-19) | | | |
| 12.7 | Simulation de deutéranopie et impression en niveaux de gris de la carte et d'un graphique en barres empilées | Classes et séries restent distinguables (formes, motifs, libellés) | | | |
| 12.8 | États vides et erreurs : couper le réseau pendant une navigation | Bandeau « Hors connexion », « Réessayer », reprise au retour du réseau | | | |

---

## 13. Réserves

### 13.1 Réserves bloquantes (empêchent l'acceptation)

| N° | Cas | Description | Exigence SRS | Action corrective | Responsable | Échéance |
|---|---|---|---|---|---|---|
| B-1 | | | | | | |

### 13.2 Réserves non bloquantes (acceptation sous condition de correction)

| N° | Cas | Description | Exigence SRS | Action corrective | Responsable | Échéance |
|---|---|---|---|---|---|---|
| NB-1 | | | | | | |

### 13.3 Éléments non testables lors de cette séance (reportés)

| Cas | Motif | Condition de recette | Responsable |
|---|---|---|---|
| | | | |

## 14. Décision

- [ ] **Recette acceptée** sans réserve.
- [ ] **Recette acceptée avec réserves** : les réserves non bloquantes listées en 13.2 sont corrigées aux échéances indiquées ; les éléments de 13.3 font l'objet d'une recette complémentaire.
- [ ] **Recette refusée** : les réserves bloquantes de 13.1 sont levées puis une nouvelle séance est tenue.

Point de départ de la période de garantie (90 jours, R-CT-7) : date de la présente acceptation, ou de la levée de la dernière réserve bloquante.

## 15. Signatures

| Organisation | Nom et fonction | Date | Signature |
|---|---|---|---|
| OIM Madagascar (responsable métier) | | | |
| OIM (point focal protection des données), si présent | | | |
| CBC (maître d'œuvre) | | | |
| Exploitation (Saturin), pour la section 11 | | | |

Annexes : captures `C-<cas>`, compte rendu de recette automatisée (`docs/qa/recettes/<version>-<date>.md`), inventaire des licences (`license-report`), rapport du test de charge, exports CSV et fichiers générés pendant la séance (sans donnée réelle).
