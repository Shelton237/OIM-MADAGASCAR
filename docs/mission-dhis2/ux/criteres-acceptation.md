# Console DHIS2 — critères d'acceptation par écran

Révision du 14 novembre 2026, agent `ux-product-designer`. Destinataires : `frontend` (implémentation et tests de composants), `integration-qa` (tests de contrat et scénarios sur FakeDhis2 puis labo), `reviewer-qa` (revue). Références : `parcours.md` (§ entre crochets), `microcopie.md`, `etat-actuel.md` (défauts D1-D16).

Chaque critère est **vérifiable** : par un test automatisé (TA), un contrôle manuel documenté (CM), ou les deux. « Route à créer » : le critère ne s'applique qu'une fois la route livrée par `workflow-reports` ; avant, c'est le critère de repli qui s'applique. Données : uniquement le jeu synthétique (`DEMO_SEED=1`) et des UID fictifs. Aucun critère n'est réputé satisfait sans exécution réelle ; seule la CI de la PR fait foi pour les tests automatisés.

## 0. Critères transverses (tous les écrans)

| ID | Critère | Vérif. |
|---|---|---|
| T-01 | Tout texte visible et tout nom accessible passe par `adm.export.*` ; mêmes clés et mêmes variables en FR et EN ; aucune branche ICU ne commence par un mot ; `features/shell/i18n.test.ts` passe | TA |
| T-02 | Aucune couleur, taille, rayon ou police en dur : `grep -rnoE "#[0-9a-fA-F]{3,8}\b" apps/web/features/admin/export` ne renvoie rien ; seuls les jetons de `tokens.css` sont utilisés | TA/CM |
| T-03 | Chaque statut (tag, ligne de contrôle, état de correspondance) contient un mot ; la couleur n'est jamais seule (vérifier en niveaux de gris) | CM |
| T-04 | Navigation complète au clavier, focus visible sur chaque contrôle, ordre de tabulation = ordre visuel ; boîtes de dialogue : focus piégé, Échap ferme, focus rendu au déclencheur | CM (+ TA dialogue, `Dialog.test.tsx` comme modèle) |
| T-05 | 360 px de large : aucun défilement horizontal de la page ; tableaux remplacés par des cartes ; boutons d'action pleine largeur ; dialogues plein écran sous 720 px | CM (captures clair et sombre jointes à la PR) |
| T-06 | Thème clair et sombre : contraste texte ≥ 4,5:1, contrôles et focus ≥ 3:1, tags d'état lisibles dans les deux thèmes | CM |
| T-07 | Aucune valeur de secret dans le DOM, le stockage du navigateur, les URL, les réponses affichées ni la console du navigateur ; seul `secretHint` ou « Enregistré » apparaît | TA (rendu) + CM (outils du navigateur) |
| T-08 | Aucune donnée individuelle affichée : uniquement codes, UID, comptes, statuts, messages DHIS2 sur des métadonnées | CM + revue |
| T-09 | Contrôle non autorisé absent (pas grisé), sauf envoi réel fermé (grisé + raison liée par `aria-describedby`) ; un 403 serveur s'affiche « Droits insuffisants » | TA |
| T-10 | Toute erreur serveur connue (`microcopie.md` §10) affiche le message traduit ; le texte d'origine anglais n'apparaît que dans « Détail technique » replié | TA |
| T-11 | Les changements d'état asynchrones sont annoncés une fois dans une région `aria-live="polite"`, pas à chaque rafraîchissement | TA (nombre de mises à jour de la région) |
| T-12 | Le contrat client correspond à la vue serveur : `secretSet`/`secretHint`, `scope.period`, `summary`, `excludedCount`, `attempts`, `maxAttempts`, `nextAttemptAt` (défaut D1) ; un test de contrat compare le type client à `targetView`/`jobView` | TA (integration-qa) |

## 1. Liste des cibles [§0.5]

| ID | Critère | Vérif. |
|---|---|---|
| L-01 | Administrateur : toutes les cibles du pays ; bouton « Nouvelle cible » présent | TA |
| L-02 | Analyste titulaire de `export:run` sur un projet : la page s'ouvre (plus de refus D10), seules les cibles renvoyées par `GET /export-targets` apparaissent, sans « Nouvelle cible » | TA |
| L-03 | Validateur siège : pas d'entrée de navigation ; accès direct à l'URL → « Droits insuffisants » | TA |
| L-04 | Chaque cible montre nom, hôte (jamais d'identifiant dans l'URL), type, type de période, état Active/Désactivée en texte, état des envois réels en texte, compteur `mappingCount` | TA |
| L-05 | Vide administrateur : message + « Configurer une première cible » qui ouvre l'assistant ; vide analyste : message sans action | TA |
| L-06 | Chargement : squelette ; erreur : message + « Réessayer » qui relance la requête | TA |

## 2. Assistant de connexion [A]

| ID | Critère | Vérif. |
|---|---|---|
| A-01 | Quatre étapes affichées en liste ordonnée ; l'étape courante porte `aria-current="step"` et le texte « Étape N sur 4 » ; au changement d'étape, le focus est sur le titre de l'étape | TA |
| A-02 | « Suivant » valide l'étape : nom vide, URL non https, URL avec identifiant, `?` ou `#`, UID d'ensemble de données mal formé → message sous le champ, `aria-invalid`, résumé d'erreurs en tête avec liens ; l'étape ne change pas | TA |
| A-03 | Type « Fichier plat » : l'étape 2 montre format, séparateur, préfixe ; l'étape 3 (authentification) est sautée et le compteur devient « sur 3 » | TA |
| A-04 | Champ secret de type mot de passe, vide à l'ouverture, `autocomplete="new-password"` ; « Afficher pendant la saisie » bascule l'affichage et revient masqué en quittant l'étape | TA |
| A-05 | Le récapitulatif (étape 4) n'affiche jamais le secret, seulement « Secret saisi, il ne sera plus affiché » | TA |
| A-06 | Le réglage de suppression des valeurs retirées est visible (paramètres avancés et récapitulatif) avec sa valeur effective ; valeur par défaut = celle décidée par la DG (proposition : désactivé) | TA + décision tracée |
| A-07 | « Enregistrer et tester » envoie `POST /export-targets` avec `enabled: false` et `liveEnabled: false`, puis `POST /export-targets/:id/test` ; un seul enregistrement même en cas de double clic | TA (integration-qa sur FakeDhis2) |
| A-08 | Test réussi (FakeDhis2 renvoyant une version) : « Connexion établie » ; avec la route enrichie, la version renvoyée est affichée telle quelle ; **repli** sans route enrichie : aucune version affichée, `detail` dans « Détail technique » | TA |
| A-09 | Test en échec : 401 → message identifiants + action « Remplacer le secret » qui ramène à l'étape 3 ; 404 → message URL + retour étape 2 ; redirection, adresse refusée, délai, réseau → messages de `microcopie.md` §4 | TA (FakeDhis2 par cas) |
| A-10 | Après échec, retour à une étape : la suite se fait par `PATCH` sur la même cible (aucune seconde cible créée) | TA |
| A-11 | Fermer l'assistant après l'enregistrement laisse une cible « Désactivée » dans la liste ; fermer avant l'enregistrement ne crée rien | TA |
| A-12 | Nom déjà utilisé (409) : message sous le champ nom, saisies conservées sauf le secret | TA |
| A-13 | Aucune mention de compatibilité de version (« compatible », « supportée ») tant que EXT-01/EXT-05 ne sont pas tranchées | revue |
| A-14 | 360 px : étapes lisibles, boutons Suivant/Précédent empilés pleine largeur, pas de défilement horizontal | CM |

## 3. Onglet Connexion [A.4, A.5]

| ID | Critère | Vérif. |
|---|---|---|
| C-01 | Aucun changement n'est enregistré au changement d'un champ : chaque section a « Modifier », « Enregistrer », « Annuler » (corrige D4, D6) | TA |
| C-02 | Déclencheur « Planifié » : les champs de planning apparaissent et sont envoyés dans le même `PATCH` ; `schedule_required` ne peut pas être provoqué depuis l'écran | TA |
| C-03 | Changement d'origine de l'URL : le secret devient obligatoire dans le formulaire avant envoi ; si le serveur répond `credentials_required`, le message s'affiche sous le champ secret | TA |
| C-04 | « Retirer le secret » et « Désactiver » ouvrent une confirmation qui nomme la cible et l'effet ; « Annuler » ne déclenche aucune requête | TA |
| C-05 | « Ouvrir les envois réels » : réservé à l'administrateur ; grisé avec raison si aucun test réussi connu ; confirmation avec saisie du nom exact, bouton de confirmation inactif tant que le nom diffère | TA |
| C-06 | « Fermer les envois réels » toujours possible, confirmation simple | TA |
| C-07 | Analyste : onglet en lecture seule (aucun bouton Modifier, Tester, Retirer, Ouvrir) avec la mention « Lecture seule » | TA |
| C-08 | Chaque écriture réussie affiche « … enregistré(e) et journalisé(e) » ; un événement d'audit correspondant existe (`export_target.update`, `export_target.test`) et ne contient pas le secret | TA (integration-qa, lecture de l'audit) |
| C-09 | Dernier test : avec `lastTest` (route à créer) → résultat, version, date ; **repli** → « Jamais testée » ou résultat du test de la session courante uniquement | TA |

## 4. Correspondances [B]

| ID | Critère | Vérif. |
|---|---|---|
| M-01 | Onglet présent pour l'administrateur seulement ; l'analyste voit « Les correspondances sont gérées par un administrateur » et le compteur | TA |
| M-02 | Tous les indicateurs actifs du projet sont listés, mappés ou non ; un indicateur sans ligne est « Non mappé » | TA |
| M-03 | Aucune valeur d'UID n'est préremplie ni suggérée (ni par nom, ni par ordre, ni par import implicite) | TA + revue |
| M-04 | UID (élément, combinaisons, unité d'organisation) contrôlé au format 11 caractères, une lettre puis lettres/chiffres, pour une cible DHIS2 ; contrôle absent pour un fichier plat | TA (cas : 10 car., 12 car., commence par un chiffre, caractère spécial, valide) |
| M-05 | Deux lignes actives avec même élément et mêmes combinaisons → les deux « Conflit » ; deux unités vers la même unité d'organisation → « Conflit » ; « Enregistrer » inactif avec la raison liée ; le résumé liste les lignes avec liens qui déplacent le focus sur la ligne | TA |
| M-06 | Une ligne inactive n'entre pas dans la détection de conflit (même règle que le serveur) | TA |
| M-07 | Unités : colonne « Origine » distingue correspondance de la cible, référentiel, aucune ; deux unités héritant du même identifiant du référentiel → avertissement non bloquant | TA |
| M-08 | Unités : recherche, filtre par niveau, pagination ; 20 000 lignes synthétiques restent utilisables (aucune liste déroulante de toutes les unités) | TA + CM performance |
| M-09 | « Enregistrer » ouvre une confirmation avec les comptes ajouts / modifications / retraits et la phrase « Retirer une correspondance ne supprime aucune valeur déjà présente dans DHIS2 » | TA |
| M-10 | `422 duplicate_mapping` du serveur : saisie conservée, lignes marquées si `details` le permet, sinon message de synthèse | TA (integration-qa) |
| M-11 | Quitter l'onglet avec des modifications non enregistrées → dialogue « Quitter sans enregistrer ? » | TA |
| M-12 | Chaque action de ligne a un nom accessible complet (« Modifier la correspondance de IND_X ») ; le tableau a un `caption` | TA |
| M-13 | Transformation : l'exemple calculé suit multiplicateur, décimales et arrondi | TA |

## 5. Import et export CSV [B.4]

| ID | Critère | Vérif. |
|---|---|---|
| X-01 | Rien n'est modifié avant l'aperçu ; l'aperçu montre ajouts, modifications, inchangées, retraits (listés), erreurs avec numéro de ligne | TA |
| X-02 | Une seule ligne en erreur rend « Appliquer à la liste » inactif ; cas couverts : en-tête absent, colonne inconnue, indicateur ou unité inconnu, UID mal formé, doublon dans le fichier, nombre invalide, dépassement de 2 000 / 20 000 lignes, fichier non UTF-8 | TA (fichiers synthétiques dans les tests) |
| X-03 | Séparateurs `,` et `;` acceptés ; BOM UTF-8 accepté | TA |
| X-04 | « Appliquer à la liste » ne fait aucun appel réseau ; l'enregistrement passe par M-09 | TA |
| X-05 | Export puis réimport du même fichier → 0 ajout, 0 modification, 0 retrait | TA |
| X-06 | Export : cellules commençant par `=`, `+`, `-`, `@` neutralisées ; nom de fichier `correspondances-indicateurs-<cible>-<AAAA-MM-JJ>.csv` (ou `unites`) | TA |

## 6. Prévalidation et simulation [C]

| ID | Critère | Vérif. |
|---|---|---|
| P-01 | Sans projet dans la barre de contexte : message et étapes inactives | TA |
| P-02 | Le sélecteur de période suit le type de période de la cible et affiche début, fin et code DHIS2 (`2026W44`, `202611`, `2026Q4`, `2026`, `20261102`) ; le code affiché est celui que produit le connecteur pour les mêmes dates | TA (comparaison avec la fonction de période du worker, integration-qa) |
| P-03 | Plage libre : uniquement en paramètres avancés, avec l'avertissement « plusieurs périodes DHIS2 » | TA |
| P-04 | États proposés = états exportables de la cible ; impossible d'en ajouter | TA |
| P-05 | Chaque contrôle porte un niveau en texte : Conforme, Avertissement, Bloquant, Non vérifié ; sans route de prévalidation, l'existence des UID est « Non vérifié », jamais « Conforme » | TA |
| P-06 | La simulation est lançable même avec un bloquant ; l'envoi réel ne l'est pas | TA |
| P-07 | `POST /export-jobs` en `dry_run` : suivi `queued` → `running` → `dry_run` affiché en texte ; une seule annonce par changement | TA |
| P-08 | Réponse `200` avec `duplicateOf` : message « Une simulation identique est déjà en cours » + lien, pas de toast « lancée » (corrige D16) | TA |
| P-09 | Résultat : valeurs prêtes = `rowCount`, exclues = `excludedCount`, à retirer = `summary.toRetract` (0 si absent) ; exclusions par motif avec libellé traduit pour les 7 motifs de `points.ts` ; `suppressed` présenté comme protection, sans action | TA (integration-qa : jeu synthétique produisant chaque motif) |
| P-10 | Aperçu : 50 premières valeurs de la charge, tableau avec `caption`, « Voir plus » ; aucune autre donnée que élément, unité d'organisation, période, combinaisons, valeur | TA |
| P-11 | Téléchargement JSON (`?download=1`) journalisé `export.payload.download` ; téléchargement CSV aux mêmes colonnes que l'aperçu, cellules neutralisées | TA |
| P-12 | `409 not_ready` : boutons de téléchargement inactifs avec la raison | TA |
| P-13 | `toRetract > 0` : avertissement visible même envois réels fermés | TA |
| P-14 | Empreinte SHA-256 affichée tronquée, copiable en entier | TA |
| P-15 | « Envoyer vers DHIS2 » actif seulement si : cible active, envois réels ouverts, aucun bloquant, simulation terminée de la même période ; sinon grisé avec la raison | TA |
| P-16 | Confirmation d'envoi : hôte, période et code DHIS2, nombre de valeurs de la simulation, ligne de suppression seulement si > 0, mention du recalcul ; « Annuler » sans requête | TA |
| P-17 | Avec la route de prévalidation (à créer) : les contrôles en ligne s'affichent par niveau avec la date du contrôle ; lisibles par un analyste | TA (integration-qa sur labo, MDH-03) |
| P-18 | « Simuler dans DHIS2 (labo) » n'apparaît pas tant que la route n'existe pas ; ensuite distinct de la simulation locale | TA |

## 7. Échanges : liste et détail [D]

| ID | Critère | Vérif. |
|---|---|---|
| J-01 | Liste : date, période (libellé de `scope.period` + code DHIS2), mode, déclencheur, résultat en texte, valeurs ; colonne période jamais vide pour un échange ayant un périmètre (corrige D1) | TA |
| J-02 | Compteurs « À traiter » (échecs, partiels, nouvelles tentatives prévues) calculés sur les échanges chargés, en texte | TA |
| J-03 | Filtres résultat, mode, dates : appliqués à la page chargée avec la mention « Filtre appliqué aux échanges chargés » ; avec les paramètres serveur (à créer), la mention disparaît | TA |
| J-04 | « Charger les suivants » utilise `offset` ; absent quand moins de `limit` échanges sont revenus | TA |
| J-05 | `retry_wait` : prochaine tentative et « tentative N sur M » affichées ; aucun bouton de relance | TA |
| J-06 | Aucun bouton « Réessayer » dans la liste ; chaque ligne a « Voir le détail » avec nom accessible complet | TA |
| J-07 | Rafraîchissement toutes les 3 s tant qu'un échange est `queued`/`running`, arrêt ensuite (comportement actuel conservé) | TA |
| J-08 | Détail : phrase d'explication du statut (`microcopie.md` §9) en première ligne ; aucun `succeeded` affiché quand le statut est `partial` | TA |
| J-09 | Détail : chronologie, périmètre, réponse DHIS2 (code HTTP, statut, compteurs attendus/importés/mis à jour/ignorés/supprimés), conflits avec la mention « message d'origine DHIS2 (non traduit) », exclusions, retraits, empreinte | TA (integration-qa : FakeDhis2 renvoyant SUCCESS, WARNING, conflit, comptes incomplets, 409, 500) |
| J-10 | Comptes incomplets : la phrase « Les comptes de DHIS2 ne couvrent pas toutes les valeurs envoyées » s'affiche | TA |
| J-11 | Le détail ne contient ni secret, ni en-tête d'authentification, ni URL avec identifiants, ni donnée individuelle ; `error` brut uniquement dans « Détail technique » | TA + revue sécurité |
| J-12 | Échange 404/403 : « Échange introuvable ou non autorisé » + retour | TA |
| J-13 | 360 px : liste en cartes, détail lisible sans défilement horizontal, compteurs DHIS2 passent à la ligne | CM |

## 8. Reprise [D.3]

| ID | Critère | Vérif. |
|---|---|---|
| R-01 | « Relancer cet envoi… » présent seulement pour `failed`, `partial`, `refused` et pour un utilisateur titulaire de `export:run` | TA |
| R-02 | Toujours une confirmation qui indique le mode (simulation ou envoi réel) et le renvoi complet ; focus initial sur « Annuler » | TA |
| R-03 | Mode réel et suppressions actives sur la cible : la phrase de suppression DHIS2 est affichée | TA |
| R-04 | Mode réel et envois réels fermés depuis : bouton grisé avec « Les envois réels sont fermés sur cette cible » | TA |
| R-05 | Après relance : le nouvel échange s'ouvre (focus sur son titre) ; l'ancien affiche « Relancé le … » avec lien ; le nouveau « Relance de l'échange du … » (`retryOf`) | TA (integration-qa) |
| R-06 | `409 not_retryable` : message traduit, liste rafraîchie | TA |
| R-07 | Avec l'option `retract: false` (à créer) : choix proposé dans la confirmation, valeur par défaut décidée par la DG | TA + décision tracée |
| R-08 | Une relance ne produit aucun doublon dans DHIS2 (mêmes clés élément, unité, période, combinaisons) | TA (integration-qa, FakeDhis2 puis labo) |

## 9. Preuves attendues dans la PR d'implémentation

- Liste des critères couverts (ID) et non couverts, avec raison.
- Captures 1280 px et 360 px, thèmes clair et sombre, pour : liste, assistant (étapes 3 et 4), Connexion, Correspondances avec conflit, aperçu d'import, résultat de simulation, détail d'un échange partiel, confirmation de relance.
- Résultat de `features/shell/i18n.test.ts` et du contrôle T-02 dans la CI.
- Pour integration-qa : scénarios FakeDhis2 nommés, date et commit d'exécution ; pas de résultat de labo annoncé sans exécution sur le labo (MDH-03).
