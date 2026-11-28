# Écarts entre l'application et les maquettes du 25 nov. 2026

Référence : `docs/design/maquettes-20261125/`. Registre tenu écran par écran pendant la mise à jour ; chaque écart est revu avec la direction avant d'être traité ou accepté. Les chiffres des maquettes sont fictifs.

## Arbitrage de la direction (27 nov. 2026)

Revue du registre avec Fabrice le 27 nov. 2026. Classement retenu ; il prime sur la colonne « État » des tableaux ci-dessous.

- **Traité avant la démonstration du 9** : Validation (recherche d'un lot, filtre par round, provenance du lot) ; icônes des titres de cartes de Rapports et de Validation.
- **Accepté tel quel** : sept compteurs d'état et boutons selon le rôle (Validation) ; numéro KoBo de la soumission et détail de réception sans réponses (Données) ; type de site du référentiel (Flux et analyses) ; deux dates au lieu d'un choix de mois (Carte, Données, Flux) et période du round (Rapports) ; « Lots à relire » (Accueil) ; libellés des boutons de Rapports ; onglet Échanges ouvert à l'arrivée et panneau « Regroupement en lots » conservé (Validation).
- **Reporté après le 9** (développement) : Rapports (sections à inclure, vignettes de pages, zoom, choix du modèle, lien de partage ; couverture et sommaire avec le modèle Word de l'OIM) ; Accueil (vignette de carte, dernière mise à jour par projet) ; Tableau de bord (export global) ; Flux et analyses (diagramme en anneau, palette à créer) ; navigation sur téléphone.
- **Placement conservé** : Formulaires KoBo reste dans l'Administration, avec ses droits ; le bandeau d'avertissement complet reste en tête du tableau de bord.
- **Toujours à trancher** : règle de masquage des totaux ; rattachement des points de suivi aux projets ; changement de projet d'un formulaire.

## 01 Accueil (relevé le 25 nov. 2026)

| Écart | Nature | État |
|---|---|---|
| Pas de vignette de carte par projet | À développer : aucun territoire n'est rattaché à un projet | À décider |
| Pas de « Dernière mise à jour » par projet | À développer : la donnée n'est pas servie par projet | À décider |
| « Imports de données » et « Données en attente » remplacés par « Lots à relire » | La notion d'import n'existe pas dans le produit | À décider |
| Le titre porte le nom de l'utilisateur | Choix d'affichage | À décider |
| Barre du haut : pas de bouton d'aide ; rôle et bouton de thème conservés | L'aide n'existe pas ; rôle et thème existent et ne sont pas supprimés | À décider |
| Quatrième raccourci « Flux et analyses » | Ajout par rapport à la maquette | À décider |
| Rendu téléphone et thème sombre non relus à l'œil | Vérification manquante | À faire |

## 02 Tableau de bord (relevé le 25 nov. 2026)

| Écart | Nature | État |
|---|---|---|
| La Période n'est pas à côté de Projet et Round : elle reste dans « Filtres de la vue » | À réorganiser | À faire |
| Pas de bouton « Exporter » dans l'en-tête (l'export existe par bloc, dans son menu) | À décider : export global à développer | À décider |
| Carte de synthèse à l'échelle du pays, haute, avec ses réglages et sa frise ; la maquette montre une carte courte centrée sur la région | À développer : cadrage sur le territoire du projet, variante compacte | À faire |
| Pas de mention « Fond de démonstration » sur la carte du tableau de bord (elle est sur l'écran Carte) | À réorganiser | À faire |
| « Répartition par type de déplacement » remplacée par le sens des flux et le transport | L'indicateur de la maquette n'existe pas dans le projet de démonstration | À décider |
| Pastilles « Données de démonstration » et « Données provisoires » en haut à droite : le bandeau provisoire reste en haut de page | Choix de prudence (avertissement complet conservé) | À décider |
| Activité récente visible des seuls lecteurs du journal d'audit | Droits actuels conservés (décision de la direction) | Accepté |

## 03 Carte de mobilité (relevé le 25 nov. 2026)

Fait : titre et sous-titre de la maquette, mention du fond de démonstration, ouverture sur le territoire du projet (unités qui contiennent ses points de suivi ; pays entier si aucun point n'est localisé).

| Écart | Nature | État |
|---|---|---|
| Barre sous le titre | Projet, Round et Période (deux dates) sont sous le titre depuis le 26 nov. ; Indicateur, Niveau, Site, couches et export restent dans la barre de la carte, juste dessous, où ils sont testés | Accepté (arbitrage confié par la direction le 26 nov.) |
| Panneau « Filtres » sur la carte | Réorganisé le 26 nov. à la demande de la direction : Projet, Round et Période sur une ligne sous le titre ; dans la carte, les filtres (indicateur, niveau, site, données validées) sur une ligne, puis les boutons d'affichage (vue nationale, particules, tableau) sur la suivante. Pas de panneau flottant sur la carte. Transport : reporté à l'étape 2 (le registre des flux réel de l'OIM porte le mode de transport, le formulaire de démonstration seulement dans l'enquête) | Fait ; transport reporté à l'étape 2 |
| Flux entre sites du projet avec étiquettes de volume | Non réalisable avec les données : les formulaires FMR et FMS recueillent le point d'observation, le sens, le transport, le pays et la région de provenance et de destination, jamais un autre point de suivi. La carte garde les flux par région et par pays. À rouvrir si le formulaire reçoit une question sur le point précédent ou suivant | Accepté (direction, 25 nov.) |
| Filtre « Moyen de transport » | Fait le 26 nov. pour les flux : le champ et les modes viennent de l'indicateur de transport du projet. Il n'est actif que si le formulaire des flux relève le transport ; sur le jeu de démonstration, le transport est demandé dans l'enquête individuelle et non dans le registre des flux, donc la liste est affichée désactivée avec la raison. Le filtre ne s'applique pas aux aires colorées ni aux cercles des points | Fait, à montrer sur des données où le registre des flux relève le transport |
| Volet « Vue du point » (passages, entrées, sorties, évolution, principaux flux) | Fait le 26 nov. : il s'ouvre au choix d'un point, sur la carte ou dans le filtre Site ; sans point choisi, le volet montre la vue d'ensemble | Fait ; écart accepté (arbitrage confié par la direction le 26 nov.) : sans point choisi, afficher un point par défaut limiterait les flux à ce point sans que l'utilisateur l'ait demandé |
| Frise simple lecture / pause | La frise actuelle (lecture, pas jour/semaine/mois, vitesse, histogramme des entrées et sorties) est conservée : elle en dit plus et elle est couverte par les tests | Accepté (arbitrage confié par la direction le 26 nov.) |
| Cadrage : marge resserrée autour du territoire ; le cadre de la carte reste plus haut que large | Forme du cadre à revoir | En cours |
| Filtre Période sur la carte | Fait le 26 nov. : la carte de synthèse suit la période du tableau de bord par la même règle que les chiffres ; l'écran Carte a ses deux dates | Fait |

## 07 Données et collecte (relevé le 26 nov. 2026)

Fait : titre, barre Projet / Round / Période avec l'état de la connexion KoBo, quatre tuiles, onglets Soumissions et Formulaires KoBo, filtres Formulaire / Point de suivi / Statut, recherche, tableau des soumissions (référence, formulaire, point, date, qualité, état, « Consulter »), volet « Suivi de la collecte » avec ses trois lignes, « Ouvrir les réglages KoBo », « Voir les lots en validation ».

Développé (n'existait pas) : la liste des soumissions reçues par projet (`GET /api/ingestion/submissions`), avec leur état de réception. Réorganisé : formulaires du projet (second onglet), journal de collecte (sous le tableau), suivi KoBo (volet de droite).

| Écart | Nature | État |
|---|---|---|
| Référence « SUB-0001 » | La maquette invente une numérotation. L'écran montre le numéro que KoBo donne à la soumission (celui que l'agent retrouve dans KoBo), ou le début de l'identifiant de la plateforme s'il manque | Accepté, à confirmer en revue |
| Colonne « État » | Les états affichés sont des états de réception calculés à partir de ce que la plateforme a enregistré (reçue, à examiner, lieu non résolu, doublon suspecté, erreur de traitement). Ce ne sont pas des états de validation : le circuit de validation n'est pas touché | Fait |
| « Consulter » | Ouvre le détail de réception (état, formulaire, point, lieu reçu s'il n'est pas reconnu, date et canal, contrôles de qualité, lot). Les réponses elles-mêmes ne sont pas affichées ici : elles restent dans l'écran Validation, avec ses droits et sa trace d'audit | Accepté, à confirmer en revue |
| Tri des colonnes Référence et Date | Fait le 26 nov. : un clic sur l'en-tête trie par ordre croissant, le suivant par ordre décroissant ; par défaut, de la plus récente à la plus ancienne | Fait |
| Tuile « Dernière synchronisation » | Remplacée par « Dernière soumission reçue » pour le projet et la période, lisible par tous les rôles ; la dernière synchronisation KoBo est dans la barre, pour l'administrateur | Accepté, à confirmer en revue |
| Tuile « Lieux non résolus » | Compte désormais les lieux non reconnus du projet et de la période (libellés distincts), et non plus la file de tous les projets | Fait (corrige le constat « 3 contre 11 » pour la tuile ; l'indicateur du bloc Qualité reste une autre mesure) |
| Période | Deux dates (comme l'écran Carte) au lieu d'un choix de mois | Accepté, à confirmer en revue |
| Onglet « Formulaires KoBo » | La liste complète des formulaires n'est lisible que par l'administrateur et le chef de projet (règle existante) ; les autres rôles voient les formulaires qui ont des soumissions dans le filtre de la liste | Inchangé |
| Pastilles « Exemple » du volet de droite | Remplacées par l'état réel (réception active ou non, lieux à résoudre) pour qui a le droit de le lire | Fait |

## 08 Formulaires KoBo (relevé le 26 nov. 2026)

Fait : titre et sous-titre, barre d'actions (Importer un XLSForm, Découvrir les formulaires, recherche), filtres Projet / Source / Statut, liste des formulaires à gauche avec version, projet et état, détail à droite avec projet, source et dernier rattrapage, cinq onglets (Vue d'ensemble, Correspondance des champs, Utilisation des données, Versions, Journal), parcours « Formulaire → Données reçues → Indicateurs → Tableaux de bord et carte », tableau « Champ KoBo / Champ plateforme / Indicateur / Utilisé dans », trois tuiles, « Voir le journal », « Configurer les correspondances ».

Développé (n'existait pas) : la lecture des liens champ → indicateur → vue (`GET /api/analytics/form-usage`), la présentation liste et détail, les onglets Versions et Journal par formulaire. Réorganisé : association au projet, actions (synchroniser, retraiter, rattrapage complet), REST Service, pièces jointes, correspondance des champs.

| Écart | Nature | État |
|---|---|---|
| Relations du tableau | Lues dans la configuration enregistrée : rôle de chaque question (correspondance des champs), champs lus par chaque indicateur (sa définition), tableaux de bord qui affichent l'indicateur, couche de carte, pages des points de suivi, seuils. Aucune relation n'est déduite d'un nom | Fait |
| Colonne « Champ plateforme » | Rôle de la question quand elle en a un (date, lieu, point de suivi, effectif) ; pour un champ calculé par la plateforme, son code ; sinon « Aucun rôle » | Fait |
| « Source KoBo : tous les comptes » | Les comptes KoBo multiples sont reportés (décision du 26 nov.). Le filtre porte sur la source réelle du formulaire : découvert par l'API KoBo ou importé depuis un fichier XLSForm | Accepté, à revoir avec les comptes multiples |
| État « Synchronisé / À vérifier » | États tirés des faits enregistrés : synchronisé (au moins un rattrapage, aucun échec), jamais rattrapé, en échec, non associé, hors ligne | Fait |
| « Dernière synchronisation » | Affichée comme « Dernier rattrapage » du formulaire, la seule date que la plateforme enregistre par formulaire | Accepté |
| Tuile « Données à examiner : champs incomplets ou incohérents » | Compte les enregistrements du formulaire dont l'état de réception n'est pas « reçue » (même règle que l'écran Données) | Fait |
| Fil d'Ariane « Données / Formulaires KoBo » | Non fait : l'écran reste dans l'administration (`/admin/forms`), avec ses droits ; l'écran Données y mène par « Associer et configurer » | À arbitrer |
| Pastilles « Exemple » | Sans objet : tout ce qui est affiché vient de la base | Fait |

## 09 Flux et analyses (relevé le 26 nov. 2026)

Fait : nouvel écran `/flows`, entrée « Flux et analyses » du menu ; titre et sous-titre ; barre Projet / Round / Période / Point de suivi ; trois onglets « Flux de mobilité », « Points de suivi » (écran existant `/fmp`), « Enquêtes » (écran existant `/fms`) ; lien vers l'enquête santé ; tuiles Passages observés, Entrées, Sorties ; graphique « Entrées et sorties par semaine » ; « Distribution des modes de transport » ; tableau « Points de suivi et passages » ; carte « Explorer la carte » ; bandeau « Période analysée ».

Développé (n'existait pas) : la lecture d'ensemble des flux du projet (`GET /api/analytics/flows-overview`) et l'écran. Inchangé : les écrans Points de suivi et Enquête santé, atteints par les onglets.

| Écart | Nature | État |
|---|---|---|
| Diagramme en anneau des modes de transport | Remplacé par des barres avec la part de chaque mode et la base : la charte n'a pas de palette à cinq couleurs et plus, et seul le gardien du design peut en créer | À arbitrer avec le design |
| Colonne « Type » (Principal / Secondaire) | La plateforme n'enregistre pas cette notion. La colonne montre le type de site du référentiel (point d'entrée, point de suivi des flux, formation sanitaire, autre) ou « Non précisé » | Accepté, à confirmer en revue |
| Chiffres masqués | Un chiffre alimenté par moins d'enregistrements que le seuil de confidentialité du projet est affiché « < seuil » ; les parts du total sont alors toutes masquées | Fait (règle R-NF-13) |
| « Passages observés » | Indicateur « observed » du projet s'il existe, sinon entrées plus sorties | Fait |
| Période | Deux dates, comme les écrans Carte et Données, au lieu d'un choix de mois | Accepté, à confirmer en revue |
| Bandeau « Données fictives » | Sans objet ici : le bandeau de démonstration du cadre s'affiche quand l'instance est en mode démonstration | Fait |

## 05 Rapports (relevé le 26 nov. 2026)

Réorganisé (existait déjà, déplacé sans rien retirer) : titre et sous-titre ; barre Projet / Round / Période / état des données ; rangée d'actions Aperçu complet, Exporter en Word, Exporter en PDF, Historique des versions ; colonne « Sections du rapport » ; aperçu au centre ; carte « Préparation » (modèle, langue, état des données, « Voir la validation », exports Excel et PowerPoint, champs disponibles) ; carte « Assistance à la rédaction » (optionnelle, réglage du projet inchangé) ; bandeau « Diffusion » qui ouvre le dialogue existant.

Développé (petit ajout d'écran, aucune route nouvelle) : « Aperçu complet » affiche toutes les sections l'une sous l'autre ; boutons section précédente / suivante ; la période du round est affichée à côté du round ; lien vers l'écran Validation.

| Écart | Nature | État |
|---|---|---|
| Cases à cocher « sections à inclure » | À développer : le fichier suit le modèle déposé, la génération ne sait pas retirer une section. Aucune case sans effet n'est affichée ; la liste sert à choisir la section montrée | À décider |
| Vignettes de pages, « 1 / 34 », zoom, plein écran | À développer : l'aperçu est indicatif, par section, sans pagination réelle (la mise en page finale est celle du modèle Word). La navigation se fait par section | À décider |
| Page de couverture avec logos et sommaire paginé | Dépend du modèle Word déposé ; l'aperçu n'affiche pas de couverture | À décider (modèle OIM à recevoir) |
| Choix du modèle dans une liste | Le modèle Word actif du projet est utilisé ; son nom est affiché, sans liste | À décider |
| Période en liste déroulante (mois) | La période est celle du round, affichée en lecture seule : un rapport ne se date que par son round | Accepté, à confirmer en revue |
| « Exporter PDF » | Copie PDF du fichier Word si le service de conversion est configuré, sinon impression de l'aperçu par le navigateur (comportement existant) | Fait, service à décider par l'exploitant |
| « Gérer la diffusion » : lien de partage | La diffusion existante envoie par courriel selon un calendrier ou à la publication ; il n'existe pas de lien de partage public | À décider |
| Libellés des boutons | « Exporter en Word », « Exporter en PDF », « Historique des versions », « Programmer / Diffuser » conservés | Accepté, à confirmer en revue |
| Icônes des titres de cartes et des sections | Titres de cartes : faites le 27 nov. (icônes de trait décoratives). Icônes par section : non reprises | Fait (titres) |
| Second sélecteur de round | Le sélecteur de round du cadre est masqué sur cet écran : le round se choisit dans la barre, qui n'offre pas « tous les rounds » | Fait |

## 06 Validation (relevé le 27 nov. 2026)

Disposition seulement. **Le circuit de validation n'est pas modifié** : états, transitions, rôles, règle des quatre yeux, publication, droits et routes sont ceux d'avant ; l'écran n'offre toujours que les transitions que le serveur autorise. Un test fige la table des transitions nommées par l'écran (`apps/web/features/workflow/transitions.test.ts`).

Réorganisé : titre « Validation des données » et sous-titre ; barre avec le projet et le round du cadre et le lien « Voir les rapports » ; compteurs par état (inchangés) ; lots à gauche et lot choisi à droite dès 1280 px ; colonnes du tableau dans l'ordre Lot, Statut, Période, Soumissions, Dernière action ; en tête du lot, son état puis une ligne Projet / Période / Soumissions ; onglets dans l'ordre Enregistrements, Échanges, Historique ; actions au pied du lot sous « Actions disponibles selon votre rôle ».

| Écart | Nature | État |
|---|---|---|
| Cinq tuiles d'état avec une phrase chacune | Le circuit a sept états (reçu, provisoire, en revue, validation régionale, validé, publié, rejeté) : les sept compteurs existants sont conservés, sans phrase | Accepté, à confirmer en revue |
| Recherche d'un lot | Fait le 27 nov. : champ de recherche par code ou nom, exécutée par le serveur (la route savait déjà chercher ; le relevé précédent se trompait sur ce point) | Fait |
| Filtres Round et Période appliqués aux lots | Fait le 27 nov. pour le round : la liste et les compteurs se limitent aux lots dont la période recoupe le round choisi dans la barre ; un lot sans dates reste toujours listé. Pas de filtre de période distinct du round | Fait (round) |
| « Provenance : formulaire KoBo » | Fait le 27 nov. : la fiche du lot nomme les formulaires d'où viennent ses enregistrements utilisables | Fait |
| Onglet « Données » ouvert par défaut, avec « Aperçu des données » et « Échanges récents » | L'onglet des enregistrements existe (« Enregistrements ») ; l'onglet Échanges reste celui ouvert à l'arrivée, comme avant | Accepté, à confirmer en revue |
| Boutons « Valider » et « Rejeter » toujours visibles | Les boutons sont ceux que le serveur autorise pour le rôle et l'état (« Soumettre au siège », « Valider le lot », « Rejeter », « Publier »…) ; sinon la raison est écrite | Fait (circuit conservé) |
| Colonne « Projet » du tableau | Affichée seulement quand aucun projet n'est en contexte | Fait |
| Flèche par ligne, icônes | Non reprises ; la ligne entière ouvre le lot | À arbitrer avec le design |
| Panneau « Regroupement en lots » | Absent de la maquette, conservé au-dessus des lots | Accepté, à confirmer en revue |

## Contrôle téléphone et thème sombre (27 nov. 2026)

Sept écrans relus à l'œil sur le jeu de démonstration, en 390 px de large (thème clair) et en thème sombre (1440 px) : Accueil, Données, Flux et analyses, Rapports, Validation, Formulaires KoBo, Carte. Captures prises par une série temporaire de la CI, retirée ensuite. Non relus : Projets, Tableaux de bord, écrans d'administration autres que Formulaires ; le thème sombre sur téléphone ; un vrai téléphone (rendu simulé par le navigateur de test).

Thème sombre : aucun défaut relevé sur les sept écrans.

Corrigé sur téléphone : l'adresse REST d'un formulaire élargissait la page ; « En validation régionale » débordait de son compteur ; le type d'un point de suivi se coupait à chaque mot.

| Constat | Nature | État |
|---|---|---|
| Barre de navigation du bas (téléphone) : Tableau, Points, Enquête, Validation, Rapports, Admin. Accueil, Projets, Carte, Flux et analyses et Données n'y sont pas, et le menu latéral n'existe pas à cette largeur | Ces écrans ne s'atteignent sur téléphone que par un lien d'un autre écran. Neuf entrées ne tiennent pas dans une barre : choix de navigation à faire | À décider |
| Tableaux larges (soumissions, lots, points de suivi) | Défilement horizontal dans leur cadre sur téléphone. Sur ordinateur, la colonne « Action » des soumissions tient dans le cadre à 1440 px depuis le 27 nov. (vu sur capture) | Téléphone : à traiter |
| Graphique « Entrées et sorties par semaine » | Une seule date sur l'axe horizontal | Corrigé le 27 nov. (cinq dates sur la démo, vu sur capture) |
| Fil d'un échange sur un enregistrement | L'étiquette « Enregistrement … · champ … » déborde sur téléphone et montre un nom technique de champ | À traiter (existait avant) |

## Constats hors maquette (anomalies, non corrigées)

- Tableau de bord : bandeau « 100 % des soumissions non validées » à côté de « 25 % de données provisoires » : **expliqué et reformulé le 27 nov.** Le bandeau montre la part provisoire la plus élevée parmi les blocs de l'écran ; quand plusieurs blocs la déclarent, il dit maintenant « Jusqu'à … des soumissions d'un bloc de cette vue ».
- Un projet sans round ni formulaire affiche des points de suivi : **expliqué le 27 nov.** Un point de suivi sans projet dans le référentiel est commun à tous les projets du pays (`listSites`, `apps/worker/analytics/src/geo.ts`). Pour qu'un projet n'affiche que ses points, il faut les lui rattacher dans le référentiel géographique : règle à confirmer par la direction. Les chiffres de flux d'un tel projet n'ont pas été examinés.
- Codes techniques au lieu de libellés (journal d'audit, activité récente de l'Accueil, origine dans le journal de collecte) : **corrigé le 27 nov.** 34 actions du journal et les 7 origines de collecte ont un libellé en français et en anglais ; le code reste en infobulle, et un code inconnu s'affiche tel quel.
- Changement de projet d'un formulaire : les soumissions passées suivent automatiquement, sans décision explicite.
- Écran Données, « 3 contre 11 » : expliqué le 26 nov. La tuile compte 3 lieux distincts non reconnus ; l'indicateur du bloc Qualité compte 11 enregistrements dont le lieu n'est pas résolu (unité « enregistrements », vérifié par `apps/worker/analytics/test/demo.test.ts`). L'indicateur du jeu de démonstration est renommé « Enregistrements sans lieu résolu ». Sur une base déjà alimentée, le nouveau libellé n'apparaît qu'après une nouvelle alimentation du jeu de démonstration (exploitant).
