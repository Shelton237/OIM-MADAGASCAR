# Journal des modifications

Toutes les évolutions notables de MDP. Format : [Keep a Changelog](https://keepachangelog.com/fr/1.1.0/), versionnage : [SemVer](https://semver.org/lang/fr/) (règles du projet : `docs/decisions/0014-versionnage-semantique.md`). Chaque PR ajoute ses entrées sous « Non publié » ; la publication suit `docs/runbooks/publier-une-version.md`.

Rubriques : **Ajouté**, **Modifié**, **Corrigé**, **Sécurité**, **Retiré**, et **Exploitation** (ce que l'exploitant doit faire en déployant : variables, scripts, migrations).

## [Non publié]

### Ajouté
- **Dossier de transfert** (audits du 6 nov. 2026, CODE-08 et CODE-09 ; demande de Fabrice du 7 nov. : pouvoir remettre un code propre que l'OIM ou un prestataire suive et fasse évoluer seul) : `CONTRIBUTING.md` (méthode en 6 étapes, branches, PR, règles, versions) ; `docs/transfert/` : guide de reprise (installation en 30 minutes, carte du code, ce qui se configure sans code), recettes de modification courantes, inventaire des accès à transférer (sans aucune valeur, avec ce qui doit être changé après remise), exercice de reprise à froid avec critères et compte rendu.
- **Base locale en une commande** : `pnpm dev:db` / `pnpm dev:db:stop` (`deploy/dev/postgis.compose.yml`, même image PostGIS que la CI, bases `mdp` et `mdp_test`) ; adresses dans `.env.example`.
- **Procédures réutilisables** `.claude/skills/` : méthode en 6 étapes, nouvelle migration, publier une version, prise en main (lisibles telles quelles par une équipe sans assistant).

### Modifié
- **Second facteur désactivé pour l'instant** (décision de Fabrice du 7 nov. 2026) : `MFA_REQUIRED_ROLES` est vide par défaut, plus aucun rôle n'est obligé (activation toujours possible dans Mon compte › Sécurité). `deploy/docker-compose.prod.yml` utilise `${MFA_REQUIRED_ROLES-}` : une valeur vide posée sur le serveur reste vide, alors que l'ancienne interpolation `:-` la remplaçait par la liste par défaut. ADR-0028 mis à jour.

### Corrigé
- Test d'intégration du workflow rendu déterministe : la lecture du journal d'audit est triée par identifiant (des événements écrits dans la même transaction partagent leur horodatage, et l'ordre de lecture sans tri n'est pas garanti). Test seul, aucun effet en production.

### Sécurité
- **Passerelle de notifications sous la garde sortante** (audit applicatif du 14 nov. 2026, constat SEC-01, gravité élevée ; ADR-0022) : les canaux Teams, webhook signé, SMS Twilio, SMS HTTP JSON et WhatsApp n'appellent plus le `fetch` global mais `createGuardedFetch({ label: "Notification channel URL" })` de `@mdp/db` : HTTPS seulement, adresse résolue (DNS) obligatoirement publique sauf hôte listé dans `OUTBOUND_ALLOWED_PRIVATE_HOSTS`, redirections jamais suivies (une réponse 3xx n'est plus rejouée avec la méthode, le corps et les en-têtes vers une autre origine). Un refus est un échec **définitif** sans nouvel essai, motif `outbound_refused (<raison>)` dans le journal des envois (repli des messages critiques inchangé). Le canal SMS HTTP JSON refuse les en-têtes `host`, `cookie` et `x-forwarded-*` (échec définitif `http_json_forbidden_header:<nom>`). Tests `apps/worker/core/gateway/outbound.test.ts` (adresse littérale privée, nom résolu en adresse privée, réponse 307 sans second appel, espion prouvant que `buildChannelAdapters()` n'utilise pas le `fetch` global). Reste à faire côté `data-core` (lot S2) : contrôle des URL dès l'enregistrement du canal (`422 outbound_refused`) et épinglage de l'adresse validée (rebinding DNS).

### Exploitation
- Notifications (SEC-01) : aucune variable nouvelle. Un agrégateur SMS ou un webhook joignable seulement sur un réseau privé doit être listé dans `OUTBOUND_ALLOWED_PRIVATE_HOSTS` (même variable que KoBo), sinon ses envois échouent avec `outbound_refused (private_address)` ; un fournisseur qui redirige doit être configuré avec son URL finale.
- Second facteur : rien à poser sur la démonstration. **Avant les données réelles OIM**, poser `MFA_REQUIRED_ROLES=administrator,project_manager,country_analyst,hq_reviewer,regional_reviewer` dans `deploy/.env`.

## [1.5.0] - 2026-11-07

### Ajouté
- **Statistiques de requêtes PostgreSQL** (audit du 6 nov. 2026) : extension `pg_stat_statements` (migration 0086, tolérante : simple avis si l'extension n'est pas disponible), préchargée par `deploy/docker-compose.prod.yml` (`shared_preload_libraries`, `PG_STAT_STATEMENTS_MAX`, suivi des requêtes de premier niveau) ; constantes normalisées, aucune valeur de paramètre conservée. Requête de lecture des 15 formes les plus coûteuses dans `docs/runbooks/supervision.md` §4 bis.
- **Analyse de vulnérabilités des images Docker** (Trivy, Apache-2.0, image épinglée) dans le job CI « Image (…) », avant toute publication : vulnérabilité critique corrigible = échec et aucune image publiée ; hautes corrigibles listées dans le résumé du job ; exceptions motivées dans `security/trivyignore` ; procédure `docs/runbooks/dependances-et-vulnerabilites.md` §6.
- **Supervision externe automatisée** (décision du 2 nov. 2026 : services gratuits UptimeRobot et healthchecks.io). Script `deploy/scripts/monitoring-setup.mjs` (Node, sans dépendance, exécutable dans un conteneur `node:22-alpine`) : crée par les API des deux services, sans doublon à la relance, les moniteurs « MDP - API health » (mot-clé `"status":"ok"` sur `/api/health`), « MDP - Login page », et les contrôles de signal de vie `mdp-backup` et `mdp-worker`, avec tous les contacts d'alerte du compte ; mode `--dry-run` ; n'affiche jamais les clés, seulement les deux adresses de ping à poser sur le serveur. Tests `.github/scripts/monitoring-setup.test.mjs` (ajoutés au job CI des garde-fous de déploiement).
- **Signal de vie du worker** (`apps/worker/src/heartbeat.ts`) : avec `WORKER_HEARTBEAT_URL`, le worker poste toutes les 5 min une ligne d'état (base, pg-boss, âge du dernier rattrapage KoBo, tâches en attente et en échec) vers healthchecks.io, et vers `/fail` si la base ou pg-boss est tombé ou si le rattrapage KoBo a plus de 2 h ; un worker arrêté ou figé ne poste plus et l'alerte part après le délai de grâce. Jamais d'adresse ni de donnée dans la ligne ni dans les journaux ; un service de supervision injoignable n'affecte pas le worker. Tests `heartbeat.test.ts`.
- Recette contractuelle (audit du 1er nov. 2026, écart B12) : `docs/qa/matrice-srs.md`, inventaire des 97 exigences du SRS MDP-SRS-001 avec statut (livré, à valider par l'OIM, partiel), preuve dans le dépôt et consigne de recette, synthèse des écarts, livrables du §14.1 et état des 18 questions ouvertes du §13 ; `docs/qa/pv-recette-modele.md`, modèle de procès-verbal de recette OIM par processus métier (cas exécutables sur le jeu de démonstration, réserves, décision, signatures) ; index `docs/qa/README.md`. Documentation seule.
- **Flux de données validées** pour Power BI, Excel et les outils des partenaires (ministère, OMS, clusters), ADR-0029 (décision du 2 nov. 2026 : la plateforme est la source de vérité des données validées, Power BI une couche de partage ; aucune donnée individuelle ne sort). `GET /api/integrations/feed/{projet}` : OData v4 minimal en lecture seule (`$metadata`, collections `Indicators`, `Periods`, `Units`, `Sites`, `Aggregates`, `Flows`, `Batches`, `$filter` par conjonctions de comparaisons, `$orderby`, `$top`, `$skip`, `$count`, `$select`, pagination `@odata.nextLink`) et CSV équivalent (`?format=csv`), sérialisation maison sans bibliothèque. Contenu : agrégats pré-calculés des lots **validés et publiés** uniquement (états exportables du projet ∩ validé/publié), **petits effectifs masqués** comme pour les rapports (seuil du projet, suppression secondaire, ventilations masquées en bloc), chaque ligne portant les lots de sa période et l'empreinte de leurs compositions gelées ; jamais une soumission ni un champ personnel. Fraîcheur : `Last-Modified` et `ETag` issus des données (jamais de l'horloge), `If-None-Match` → 304, cache serveur de 60 s par collection (rafraîchissements planifiés Power BI sans coût).
- **Jetons partenaires** (table `feed_tokens`, migration 0085) : libellé, portée (collections, niveaux), expiration, révocation immédiate, clé en paramètre d'adresse acceptée seulement si le jeton l'autorise (Power BI Service), jeton `mdpf_…` affiché une seule fois et stocké haché, limite de débit par jeton (120 requêtes/min par défaut), journal des accès (`feed_access_log` : collection, période demandée, lignes, durée, résultat), audit `feed.token.create|revoke` et `feed.read` **agrégé par jour** (jamais une ligne par requête). Un jeton ne répond que pour son projet (404 ailleurs), ses collections (403 `scope_denied`) et ses niveaux.
- Écran **Administration › Flux de données validées** (administrateurs et chefs de projet, `project:update`) : adresse du flux à copier, création d'un jeton (portée, expiration, clé en paramètre), liste avec état, dernier accès et volume, derniers accès, révocation confirmée. Textes FR/EN.
- Routes `GET|POST /api/integrations/feed-tokens`, `GET|DELETE /feed-tokens/:id`, `GET /feed-tokens/:id/accesses`.
- Guide de connexion **Power BI** (`docs/runbooks/power-bi.md`) : jeton, connecteur OData de Power BI Desktop (clé Web API ou en-tête), modèle en étoile, rafraîchissement planifié dans Power BI Service, rappel sur les licences Pro, vérification côté plateforme ; dossier `docs/powerbi/` (requêtes M prêtes à coller, modèle sémantique JSON documenté avec relations et mesures DAX, pages conseillées). Aucun fichier `.pbix`/`.pbit` : un binaire fiable ne se produit pas sans Power BI Desktop, le modèle se reconstruit en quelques minutes à partir du dossier.
- **DHIS2, préparation** : essai à blanc téléchargeable en JSON (`GET /export-jobs/:id/payload?download=1`, bouton « Télécharger le JSON » sur les essais à blanc, audit `export.payload.download`) pour validation par le ministère avant toute instance ; test d'intégration du dry run sur le jeu de démonstration (charge `dataValueSets` construite sans réseau, périodes `202603`, unités sans identifiant exclues, lots validés et publiés seulement) ; runbook `docs/runbooks/dhis2.md` (ce qu'il faut demander au ministère, configuration, essai à blanc, mise en service).
- Tests : contrat OData (`$metadata`, filtres, pagination, CSV, 304), sécurité des jetons (manquant, inconnu, révoqué, expiré, hors portée, autre projet, autre pays, clé en paramètre non autorisée, limite de débit), états non exportables absents, petits effectifs masqués, audit quotidien ; console (MSW) ; `demo-dhis2-feed.test.ts` sur le jeu de démonstration.

### Exploitation
- **Second facteur** : la valeur par défaut de `MFA_REQUIRED_ROLES` inclut maintenant `country_analyst`. Sur la **démonstration**, la décision du 2 nov. reste `MFA_REQUIRED_ROLES=` (vide) dans `deploy/.env` : à poser si ce n'est pas encore fait. En production OIM : laisser le défaut.
- Migration **0087** (additive, réversible) : table `analytics_moved_days`, déclencheur `submissions_moved_day` sur la table partitionnée (hérité par toutes les partitions), nouvelle version compatible de la fonction `analytics_dirty_days`. Aucune variable. Aucune réécriture de table.
- DHIS2 : avant la première transmission réelle, faire valider par le ministère, sur son instance de test, la suppression des valeurs retirées (`importStrategy=DELETE`, `docs/runbooks/dhis2.md` §5) ; à défaut, poser `retractRemoved: false` dans la configuration de la cible.
- Migration **0086** (additive, réversible) : extension `pg_stat_statements`. La collecte ne démarre qu'à la **recréation du conteneur `db`** (nouveau paramètre `shared_preload_libraries`), à grouper avec le dimensionnement de la base (plan d'exploitation, étape 1.10 : sauvegarde manuelle, créneau calme, `dc up -d --force-recreate db`). Variable facultative `PG_STAT_STATEMENTS_MAX` (5000). Le pipeline de déploiement ne recrée pas `db` : rien ne change avant cette action.
- **Supervision (à faire par Saturin, `docs/runbooks/supervision.md` §0)** : créer les comptes gratuits UptimeRobot et healthchecks.io, lancer `deploy/scripts/monitoring-setup.mjs` avec les deux clés d'API, puis poser `BACKUP_HEARTBEAT_URL` dans `deploy/backup.env` et `WORKER_HEARTBEAT_URL` dans `deploy/.env`, et `dc up -d worker`. Variables nouvelles **facultatives** (rien ne change si elles restent vides) : `WORKER_HEARTBEAT_URL`, `WORKER_HEARTBEAT_INTERVAL_SECONDS` (300), `WORKER_CATCHUP_MAX_AGE_SECONDS` (7200, `0` = sans contrôle du rattrapage), ajoutées à `deploy/.env.example` et au service `worker` de `deploy/docker-compose.prod.yml`. Aucune migration.
- Migration **0085** (additive, réversible) : tables `feed_tokens` et `feed_access_log`. Aucune variable nouvelle requise : `FEED_RATE_LIMIT_PER_MINUTE`, `FEED_PAGE_SIZE`, `FEED_CACHE_SECONDS` sont facultatives (défauts 120, 5000, 60 ; documentées dans `.env.example` ; à reporter dans `deploy/.env.example` par Saturin si l'exploitant veut les régler).
- Projet : la configuration facultative `settings.feed.flows` (`{ "<code indicateur>": "origin" | "destination" | "direction" }`) alimente la collection `Flows` ; vide par défaut.
- **Livrables en malagasy** (ADR-0030, décision de Fabrice du 2 nov. 2026) : la langue des rapports passe à français / anglais / **malagasy** (`ReportLocale` = `fr | en | mg` dans `@mdp/shared`), choisie par un sélecteur **« Langue du rapport »** de l'écran Rapports, indépendant de la langue de l'interface (qui reste FR/EN). Les textes fixes écrits dans les fichiers (mentions « Volavola IA », « Angona vonjimaika », titres des feuilles de graphiques, en-têtes, gravité et état des alertes, nombres en lettres), le catalogue des champs et les modèles d'exemple Word et PowerPoint (`GET /report-catalog[/sample]?locale=mg`, fichier `modely-ohatra-<code>`) existent dans les trois langues ; nombres au format `fr-MG`, dates avec les noms de mois malgaches (`mg`), balise de langue `mg-MG` dans les documents. Une autre langue est un autre rapport (ses brouillons et versions). La diffusion accepte `mg` : le fichier joint est en malagasy, l'e-mail reste en français (ou en anglais pour un rapport anglais) et indique « Langue du document : malagasy. ».
- **Rédaction IA en malagasy** : la consigne système nomme la langue du brouillon et impose un registre institutionnel ; le contexte du projet (`ai_context`) prend une troisième langue et des **exemples de style** facultatifs par langue (`examples.{fr,en,mg}`, imités pour le ton, jamais pour les chiffres) dans la même colonne JSON (aucune migration) ; Administration › IA › carte Projets : champ malagasy et section « Exemples de style (facultatif) ». Vérification des nombres inchangée.
- Tests : `apps/worker/integrations/test/reports.malagasy.test.ts` (parité des trois tables de messages, formats, rendu Word/Excel/PowerPoint et modèles d'exemple en malagasy déterministes, consigne et charge IA en `mg`), envoi d'un rapport malagasy dans `reports.distribution.test.ts`, catalogue `mg` dans `routes.test.ts`, sélecteur et contexte IA dans les tests de l'interface.

### Modifié
- **Second facteur obligatoire par défaut pour tous les rôles** (SEC-05/SEC-08) : `MFA_REQUIRED_ROLES` vaut désormais `administrator,project_manager,country_analyst,hq_reviewer,regional_reviewer` (l'analyste pays lit les données détaillées et lance les exports). Délai de grâce de 7 jours à partir de la première connexion qui constate l'obligation : aucun compte n'est bloqué sur-le-champ. ADR-0028 mis à jour.
- **Recette E2E du circuit à trois niveaux** (`validation.spec.ts`) : mission, siège (qui ne peut plus valider seul), équipe régionale, publication, historique des quatre étapes ; le projet de démonstration est passé en trois niveaux le temps du scénario puis remis dans sa configuration.
- Matrice de couverture du SRS (`docs/qa/matrice-srs.md`) mise à jour avec les changements du 6 nov.
- ADR-0018 à ADR-0028 passés au statut « accepté » (décisions de Fabrice du 2 nov. 2026 : conservation 24 mois, PDF activé, TOTP, trois niveaux, CSP appliquée, préréglages FMR/FMS) ; les points qui engagent l'OIM restent notés dans chaque ADR.
- `apps/worker/integrations/src/reports/i18n.ts` : `reportMessages` ne porte plus les textes d'e-mail, désormais dans `mailMessages` (FR/EN seulement) ; `INTL_LOCALE` remplacé par `INTL_NUMBER_LOCALE` et `INTL_DATE_LOCALE` ; `OFFICE_LANG`, `percentSign`, `mailLocaleOf`, `REPORT_LANGUAGE_NAMES`. Le contrat `ReportDataProvider` (`getAlerts`, `listIndicators`) reçoit un `ReportLocale` ; l'implémentation analytics replie déjà sur le nom français d'un indicateur sans nom dans la langue demandée.
- Les traductions malgaches des textes fixes sont à faire relire par un locuteur avant une première diffusion externe (liste dans la PR).

### Corrigé
- **Confidentialité du flux de données validées** (audits du 6 nov. 2026) : l'ETag et le cache serveur tiennent compte de la politique de confidentialité du projet (seuil de petits effectifs, états exportables, flux configurés) : un seuil relevé n'est plus jamais servi depuis le cache ni répondu « 304 Not Modified » (SEC-04) ; la collection `Sites` ne liste plus que les sites pour lesquels le projet publie des agrégats (SEC-05 ; `Units` reste le référentiel administratif public du pays).
- **Flux partenaires, ventilations nationales** : les catégories d'une ventilation nationale dont la base est sous le seuil sont masquées ensemble, comme dans les rapports.
- **Exactitude des agrégats** (audit du 6 nov. 2026, PERF-06) : quand un retraitement change le jour d'un enregistrement (date corrigée, nouvelle question de date), son projet ou son formulaire, ou le rend inutilisable (erreur de normalisation), le jour qu'il **quitte** est désormais recalculé au rafraîchissement suivant (une minute) et non plus seulement par la réconciliation nocturne : déclencheur sur `submissions` qui inscrit ce jour dans `analytics_moved_days` (migration 0087), lu par `analytics_dirty_days`. Test sur les vues de production (`binding.test.ts`).
- **DHIS2, lecture stricte des réponses** (DH-01) : une transmission n'est réussie que sur un statut `SUCCESS`/`OK` explicite et des compteurs qui couvrent toutes les valeurs envoyées ; un statut absent, inconnu ou `WARNING`, un conflit ou des compteurs incomplets donnent *Partiel* ou *Échec*, et rien n'est enregistré comme transmis.
- **DHIS2, collisions** (DH-02) : deux indicateurs ne peuvent plus viser le même élément avec les mêmes options, ni deux unités la même unité DHIS2 (`422 duplicate_mapping`) ; si le référentiel fait quand même converger deux valeurs, aucune n'est envoyée (motif `target_conflict`) au lieu que la dernière remplace l'autre en silence.
- **DHIS2, valeurs retirées** (DH-03) : un export complet d'une période supprime de DHIS2 (`importStrategy=DELETE`) les valeurs transmises auparavant que la plateforme ne produit plus (lot rouvert, enregistrement supprimé, cellule masquée), pour les éléments toujours mis en correspondance ; nombre annoncé par l'essai à blanc (`toRetract`), réponse de DHIS2 dans `summary.retracted` ; désactivable par cible (`retractRemoved: false`).
- **DHIS2, rattrapage** (DH-04) : un export planifié met en file toutes les périodes complètes écoulées depuis l'exécution précédente (12 au plus), plus seulement la dernière.

## [1.4.0] - 2026-11-02

Version de consolidation après l'audit externe du 1er novembre 2026 et les documents de l'OIM du 15 octobre : import des questionnaires FMR/FMS, rapports PowerPoint, validation à trois niveaux, second facteur, politique de sécurité appliquée, confidentialité renforcée, campagne de tests de bout en bout. Recette : `docs/qa/recettes/1.4.0-2026-11-02.md`.

### Ajouté
- **Validation à trois niveaux** (ADR-0025, courriel de l'OIM du 15 oct. 2026) : rôle de projet **Validateur régional** (`regional_reviewer`, mêmes droits de lecture et de commentaire que le validateur siège), état **En validation régionale** (`regional_review`) entre la revue et la validation, transitions par défaut mission → région → siège (`under_review → regional_review` par un second membre de la mission ou le validateur siège, `regional_review → validated | rejected` par l'équipe régionale, `validated → published` par le chef de projet). Commutateur `levels` (2 ou 3) dans la configuration du workflow : 3 pour les nouveaux projets, 2 conservé pour les projets existants par la migration, sans toucher aux lots en cours ; en mode 2 niveaux, rien ne change.
- **Règle des quatre yeux** (`fourEyes`, activée par défaut) : la personne qui a soumis un lot en revue ne peut pas effectuer l'étape suivante ; refus `403` explicite (`four_eyes`) et message dans l'écran Validation, qui n'offre alors aucune action à cette personne.
- **Analyse après validation** (`reports.requireValidated`, activé par défaut) : création de rapport, génération de version et brouillons IA refusés (`409 validation_required`) tant que le périmètre comprend des données non validées ; message dédié dans l'écran Rapports. Les projets qui l'autorisent (démonstration) gardent le chemin « inclure les données provisoires ».
- **Mode Data Validator** (`regional.mode = "external"`) : pour un lot en validation régionale, fichier de transfert Excel (`GET /api/integrations/datasets/:id/regional-export`, colonnes de l'écran Validation, sans donnée personnelle, journalisé) et action **Enregistrer la décision régionale** (`POST /api/core/datasets/:id/regional-decision` : validé ou rejeté, référence externe, date, motif) pour le validateur siège et le chef de projet, journalisée et visible dans l'Historique avec sa référence. Aucune intégration réseau avec Data Validator.
- Notifications : événement **Lot en attente de validation régionale** (`dataset_awaiting_regional_review`, préférences, e-mail et canaux courts FR/EN) ; en trois niveaux, « Lot à relire » prévient aussi les analystes de la mission et « Lot validé » le validateur siège.
- **Vérification en deux étapes (second facteur TOTP)** (ADR-0028, audit du 1er nov. 2026 B5) : activation depuis le menu utilisateur › *Sécurité du compte* (code QR rendu dans le navigateur sans bibliothèque, clé en texte, confirmation par un premier code, 10 codes de récupération affichés une seule fois), connexion en deux temps (mot de passe, puis code sur `/login/mfa` ; session intermédiaire de 5 minutes sans aucun droit), « Se souvenir de cet appareil 30 jours » (cookie séparé, jeton haché, appareils listés et révocables), désactivation avec mot de passe et code, nouveaux codes de récupération. Secret chiffré au repos, anti-rejeu d'un code déjà accepté, tentatives limitées par compte et par IP comme le mot de passe.
- **Obligation par rôle** : les rôles listés dans `MFA_REQUIRED_ROLES` doivent s'enrôler ; bannière et délai de grâce `MFA_GRACE_DAYS` à compter de la première connexion, puis accès limité à la page d'activation (`403 mfa_enrolment_required`). Administration › Utilisateurs : état MFA (activée, à activer, désactivée) et bouton **MFA** pour **réinitialiser** le second facteur d'un utilisateur (facteur, codes et appareils supprimés, sessions fermées, e-mail automatique, audit `user.mfa_reset`).
- API : `GET /auth/mfa`, `POST /auth/mfa/enrol`, `POST /auth/mfa/enrol/confirm`, `POST /auth/mfa/verify` (remplace le `501`), `POST /auth/mfa/disable`, `POST /auth/mfa/recovery-codes`, `DELETE /auth/mfa/devices[/:id]`, `POST /users/:id/mfa-reset` ; `POST /auth/login` renvoie `mfaObligation` et `method`. Événements d'audit `auth.mfa_enrolment_started`, `auth.mfa_enrolled`, `auth.mfa_verified`, `auth.mfa_failed`, `auth.mfa_recovery_used`, `auth.mfa_recovery_codes_regenerated`, `auth.mfa_disabled`, `auth.trusted_device_revoked`, `user.mfa_reset` ; message système `mfa_reset` de la passerelle de notifications.
- `@mdp/shared` : `mfa.ts` (méthodes d'authentification et de second facteur, obligation par rôle, base32, URL `otpauth`, schémas) ; `@mdp/db` : `totp.ts` (RFC 4226 / 6238, vecteurs de la RFC en test), `mfa.ts` (services), erreurs `invalid_mfa_code` et `mfa_enrolment_required`.
- Procédure `docs/runbooks/comptes-et-acces.md` (activer, code refusé, téléphone perdu, réinitialisation, réglage de l'obligation).
- **Import des XLSForm hors ligne** (ADR-0023) : `POST /api/ingestion/forms/import-xlsform` et bouton *Importer un XLSForm* (Administration › Formulaires KoBo). Le fichier `.xlsx` (feuilles `survey`, `choices`, `settings`) est converti vers la forme de l'API KoBo puis versionné comme un formulaire découvert ; le formulaire est marqué **Hors ligne** (identifiant provisoire `xlsform-<id_string>`, statut `offline`, exclu du rattrapage, de la réconciliation et de la synchronisation planifiée) jusqu'à ce qu'un projet KoBo portant le même `id_string` le **rattache automatiquement** à la découverte ou à une synchronisation du schéma, en conservant configuration, projet associé, versions et données (audit `form.attach`). Les listes de choix réduites à une valeur fictive ou lues dans un fichier joint KoBo sont signalées « à compléter depuis KoBo ».
- **Préréglages de normalisation** FMR (registre de flux : groupe, effectif `sum()` des huit compteurs, ventilations sexe / groupe d'âge / direction) et FMS (enquête individuelle : sexe, groupe d'âge, nationalité, taille de la famille via `count()`), reconnus par les noms de questions (table déclarative, ADR-0004), appliqués à la création du formulaire avec les **champs personnels exclus** par défaut (enquêteur, remarques ; pour FMS test VIH et sa date, antécédents de santé) et une précision GPS de 3 décimales.
- Modèle de normalisation : `sum(a, b, …)` sur plusieurs questions, `subject.breakdowns` (effectifs par catégorie, stockés dans `submissions.subject._breakdowns`), `geopointPrecision` (coordonnées arrondies avant stockage, appliqué au webhook, au rattrapage et au retraitement).
- **Sites** : alias par site (`POST /sites` accepte `aliases`, `Site.aliases`), import en masse `POST /api/ingestion/sites/import` (lignes ou préréglage), `GET /api/ingestion/sites/presets` ; jeu `dtm-fmp-madagascar` des 8 points de suivi DTM (Mahajanga, Toliara) avec les codes et libellés des deux formulaires comme alias, coordonnées publiques approximatives.
- Fixtures synthétiques : deux XLSForm de test à la structure exacte des questionnaires de l'OIM (enquêteurs fictifs) et un générateur de soumissions KoBo FMR / FMS (`@mdp/ingestion`, `synthetic.ts`) pour les tests et la démonstration.
- Procédure : étape « 0. Avant le jeton » dans `docs/runbooks/kobo-jour-j.md`.
- **Rapports PowerPoint** (ADR-0024) : un modèle `.pptx` se dépose comme un modèle Word ou Excel (mêmes contrôles de taille et d'archive), avec les mêmes balises dans les zones de texte et les tableaux des diapositives (`{ind.CODE}`, `{period.*}`, `{#site_table}`, `{#alerts}`, `{ai.KEY}`, `{chart.*}` ; balises coupées en plusieurs runs recollées, lignes de tableau répétées). Une forme qui ne porte qu'une balise `{chart.*}` devient un graphique natif modifiable de même position et taille. Génération déterministe (dates fixes, archive canonique), données validées seulement par défaut, lots gelés et empreintes, PDF par le convertisseur optionnel ; quand les chiffres incluent du provisoire, chaque diapositive porte un tampon « BROUILLON - données provisoires, non validées » en plus de `{data.notice}`.
- Écran Rapports : « Exporter en PowerPoint » ; « Champs disponibles » propose un **modèle d'exemple PowerPoint** (A4 portrait aux couleurs du projet, sans logo : couverture, chiffres clés, une forme par graphique, tableaux à ligne répétée), accepte un `.pptx` à vérifier, et les administrateurs y **déposent un modèle** (Word, Excel ou PowerPoint). Diffusion : PowerPoint parmi les pièces jointes (un seul format bureautique en plus de celui du rapport).
- Nouveaux champs pour tous les formats : `{ind.CODE.n}` (effectif de référence), `{n}` et `{share_n}` (part avec son dénominateur) dans les boucles et le tableau des points, `{ind.CODE.perObservedDay}` / `{ind.CODE.observedDays}` (moyenne par jour effectivement observé), `{ind.CODE.perDay}` / `{period.days}`, `{fig}` et `{tab}` (numérotation automatique des figures et tableaux), `{chart.bar.A+B}` (barres empilées, une série par indicateur) et `{chart.pie.A+B+C}` (une part par indicateur à partir de son total).

### Sécurité
- Dépendances : Next.js 16.4.3 et zod 4.6.7 (PR Dependabot #24) ferment les quatre avis (GHSA-673q-mjm6-r5xr, GHSA-2464-fhr4-w9xw, GHSA-p3m5-59mp-jv5r, GHSA-mrhx-c7xc-m3w5) ; les exceptions temporaires du 1er nov. sont retirées de `security/audit-exceptions.json`.
- **Content Security Policy appliquée** (ADR-0026 ; audit du 1er nov. 2026, B6) : `apps/web/proxy.ts` pose sur chaque page un `Content-Security-Policy` avec nonce par requête (`script-src 'self' 'nonce-…' 'strict-dynamic'`, plus d'`unsafe-inline` pour les scripts, `object-src 'none'`, `base-uri 'self'`, `frame-ancestors 'none'`, `form-action 'self'`, `connect-src`/`img-src`/`font-src` sur la même origine, `blob:` pour les ouvriers de la carte) ; les en-têtes CSP et `x-nonce` envoyés par le client sont écrasés. `style-src` garde `'unsafe-inline'` (attributs `style` rendus par React, MapLibre, ECharts) ; une politique stricte sans ce résidu part en `Report-Only` pour mesurer ce qui reste. Nouveau récepteur `POST /api/core/csp-report` (sans session, corps borné à 16 Kio, limite de débit par adresse, résumé seulement dans les journaux). Réponses `/api/*` : `default-src 'none'`.
- **Audit des dépendances bloquant** (audit du 1er nov. 2026, B7) : dans la CI, `pnpm audit --prod --audit-level=high` arrête la fusion sur tout avis haut ou critique non listé dans `security/audit-exceptions.json` (identifiant, justification, date d'expiration ; une exception expirée bloque aussi). Script `scripts/audit-check.mjs` (testé par `node --test`), procédure `docs/runbooks/dependances-et-vulnerabilites.md`.
- **Webhook KoBo** (audit du 1er nov. 2026, B9) : le corps est lu en flux et refusé (`413 payload_too_large`) dès que 2 Mio d'**octets** sont dépassés, que `Content-Length` soit absent, mensonger ou que le texte contienne des caractères multi-octets (auparavant : contrôle de `Content-Length` puis lecture complète et comparaison en unités UTF-16).
- `verifyMfa()` ne répond plus `501` : le second facteur est opérationnel (voir « Ajouté »). Une session dont le second facteur est attendu n'a aucun droit et ne glisse pas ; l'enrôlement ferme les autres sessions de l'utilisateur, la réinitialisation par un administrateur les ferme toutes.
- **Recette de bout en bout automatisée** (audit du 1er nov. 2026, B10) : campagne Playwright (`apps/web/e2e/`, Chromium) exécutée par la CI sur le jeu de démonstration synthétique avec les quatre comptes de démonstration : authentification (refus anonyme, mauvais mot de passe, déconnexion, session révoquée), isolation entre projets et par état, tableau de bord et carte (chiffres, FR/EN, thème sombre), points de suivi et enquête santé (chiffres comparés à l'API), circuit de validation à deux niveaux (soumission, commentaire, validation, publication, historique, transitions refusées), rapports (catalogue, modèles d'exemple Word et PowerPoint, génération Word par le worker, mention « Brouillon »), import d'un XLSForm hors ligne, accessibilité (axe-core sur 7 écrans, 360 px, clavier). Procédure et archivage de la recette datée par version : `docs/qa/recette-e2e.md`, `scripts/e2e-summary.mjs`, étape ajoutée à `docs/runbooks/publier-une-version.md`.
- Noms accessibles sur les cartes de chiffres clés (tableau de bord, points de suivi) : `role="group"` nommé par le libellé du chiffre.

### Modifié
- `GET /api/core/datasets/:id` renvoie `workflow` (`levels`, `fourEyes`, `regionalMode`), `regionalDecisionAllowed` et le blocage `four_eyes` ; `GET|PUT /api/core/projects/:id/workflow` portent `levels`, `fourEyes`, `regional`, `reports` (`transitions` omises = défauts du nombre de niveaux). Le compteur de lots à traiter du menu additionne revue mission et validation régionale ; filtres, badges, carte et seuils connaissent le nouvel état.
- Jeu de démonstration : circuit à deux niveaux explicite, règle des quatre yeux désactivée et analyse provisoire autorisée (un seul compte déroule tout le circuit).
- `packages/shared` : `REPORT_FORMATS` compte `pptx` (`ReportFormat`), périmètre `data-core` informé.
- Page de connexion : `mfaRequired` redirige vers l'étape du code au lieu d'afficher « non disponible » ; les gardes de l'interface envoient une session en attente vers `/login/mfa` et un utilisateur obligé non enrôlé vers `/account/security?required=1`.
- Un graphique `{chart.pie.A+B}` n'est plus une erreur « un seul indicateur » ; les doublons et le trop grand nombre de séries restent refusés.
- Correspondance des champs (Administration › Formulaires KoBo) : avertissement FR/EN à côté des champs personnels exclus, « exclusion définitive, le retraitement ne restaure pas » ; texte d'aide corrigé (« Retraiter » retire bien une question cochée après coup des soumissions déjà stockées).
- Administration › Conservation : bannière « politique par défaut, à valider par le responsable des données » tant qu'aucune politique n'est enregistrée pour le projet, avec la durée de minimisation du déploiement.

### Sécurité
- **Audit externe du 1er nov. 2026, B4 (P1)** — la boîte d'attente du webhook (`ingestion_inbox`) recevait le JSON KoBo tel quel. Les champs personnels du formulaire (`excludeFields`, R-NF-15, ADR-0011) et `geopointPrecision` sont maintenant appliqués **à la réception**, avant l'écriture, dès que le formulaire est connu et rattaché à un projet (ADR-0027). Formulaire inconnu ou non rattaché : ligne marquée `raw_personal_data_possible`, tâche prioritaire, exclusion à l'ingestion comme avant. Durée de secours ramenée de 7 jours à `INBOX_FALLBACK_TTL_HOURS` (48 h), balayage horaire `ingestion.inbox-purge`. Vérifié par test : la tâche pg-boss ne porte ni corps ni valeur de champ, et aucun journal n'écrit un corps. Conséquence énoncée partout (écran, runbook, API) : l'exclusion est définitive côté plateforme.
- **Audit externe du 1er nov. 2026, B3 (P1)** — les charges brutes des projets sans politique de conservation étaient gardées sans échéance et sans signal. Les projets sans politique enregistrée suivent `RETENTION_RAW_PAYLOAD_MONTHS_DEFAULT` (24 mois ; `0` = conserver), validé au démarrage ; `GET /api/core/retention` (`isDefault`) et l'écran le signalent ; l'événement d'audit `retention.purge` porte les valeurs par défaut appliquées (`defaults`) et `minimisedByDefault` / `projectsOnDefaults`. Une politique enregistrée avec « conserver » prime. Runbook : tableau des durées par défaut, qui décide, requêtes de preuve.

### Corrigé
- Bandeau : le nom accessible du logo, du menu utilisateur et du lien « Validation » (compteur épelé en texte masqué, sans `aria-label`) contient désormais leur texte visible (WCAG 2.5.3, règle `label-content-name-mismatch` d'axe-core 4.14, R-NF-20).
- Test `apps/worker/analytics/test/routes.test.ts` (contrat de la carte au pas « mois ») : l'attendu suit désormais le calendrier (les huit jours semés ne sont pas tous dans le mois courant du 1er au 7) au lieu de la valeur fixe 16 ; la CI échouait en début de mois.

### Exploitation
- Migration **0082** (`0082_workflow_three_levels`) : élargissement des contraintes `CHECK` (rôle `regional_reviewer` sur `memberships`, état `regional_review` sur `datasets`, `analytics_feed_observations` et `indicator_aggregates`, événement `dataset_awaiting_regional_review` sur `notification_preferences`), quatre colonnes avec défaut sur `workflow_configs` (`levels`, `four_eyes`, `regional_mode`, `reports_require_validated`) et données : une ligne à deux niveaux pour chaque projet existant (`levels = 2` sur les lignes déjà présentes). Sans réécriture de table ; retour arrière réversible (contraintes remises en `NOT VALID`, lignes insérées par la migration retirées). Aucune variable nouvelle.
- **Migration 0083** (`ingestion_inbox.raw_personal_data_possible`, `ingestion_inbox.form_id`, défaut d'`expires_at` à 48 h, index partiel) : additive, réversible, table vidée en continu (aucune réécriture longue).
- **Variables nouvelles, facultatives**, transmises par `deploy/docker-compose.prod.yml` : `RETENTION_RAW_PAYLOAD_MONTHS_DEFAULT` (vide = 24 mois, `0` = conserver sans limite, 1-240) et `INBOX_FALLBACK_TTL_HOURS` (vide = 48, 1-168). Une valeur hors plage empêche le démarrage du web et du worker.
- **Impact** : à la première purge nocturne après le déploiement, les projets **sans politique enregistrée** voient leurs réponses brutes de plus de 24 mois minimisées (identifiants KoBo et questions lues par les indicateurs et la normalisation conservés ; agrégats inchangés ; irréversible). Pour garder l'ancien comportement en attendant la décision de l'OIM : `RETENTION_RAW_PAYLOAD_MONTHS_DEFAULT=0` sur le serveur **avant** la fusion, ou enregistrer une politique par projet dans la console. Décision à acter par Fabrice avec l'OIM (CLAUDE.md §8).
- Nouvelle file pg-boss `ingestion.inbox-purge` (horaire), créée automatiquement.
- **CI** (`.github/workflows/ci.yml`, domaine de Saturin, modification minimale) : l'étape d'audit n'est plus en `continue-on-error` ; `audit.json` est joint à l'artefact `license-report`. Au 1er nov. 2026, quatre avis sont ouverts (Next.js 16.4.0 : GHSA-673q-mjm6-r5xr, GHSA-2464-fhr4-w9xw, GHSA-p3m5-59mp-jv5r ; zod 4.6.5 : GHSA-mrhx-c7xc-m3w5) et **exceptés jusqu'au 2026-12-01** dans `security/audit-exceptions.json` : les correctifs (next 16.4.2, zod 4.6.7) sont dans la PR Dependabot #18, à fusionner en priorité ; passé cette date, la CI bloque de nouveau.
- **Variables nouvelles (facultatives, défauts sûrs)** à connaître avant la fusion : `CSP_REPORT_ONLY` (`false` ; `true` = CSP en observation seulement, repli si une version casse un écran, sans redéploiement de code) et `CSP_REPORT_RATE_LIMIT_MAX` (`30` rapports par adresse et par minute). Déclarées dans `deploy/.env.example` et `deploy/docker-compose.prod.yml`. Apache ne doit émettre aucun en-tête `Content-Security-Policy*`. Après le déploiement : vérifier `curl -sI …/login` (en-tête `Content-Security-Policy` avec `'nonce-`) et l'absence de `csp_violation` en `enforce` dans les journaux de `web` sur un parcours complet (`docs/runbooks/supervision.md`).
- Migration **0084** (`user_mfa`, `mfa_recovery_codes`, `trusted_devices`, `users.mfa_grace_started_at`) : additive, réversible (le retour arrière remet `users.mfa_enabled` à faux : les facteurs enrôlés sont perdus).
- Variables nouvelles, toutes avec défaut (à poser dans `deploy/.env` seulement pour s'en écarter) : `MFA_ISSUER` (`MDP`), `MFA_REQUIRED_ROLES` (`administrator,hq_reviewer,regional_reviewer,project_manager` ; un rôle inconnu de la version est ignoré), `MFA_GRACE_DAYS` (`7`), `MFA_TRUSTED_DEVICE_DAYS` (`30`) ; reprises dans `deploy/docker-compose.prod.yml`.
- **Impact à la fusion** : les administrateurs, validateurs et chefs de projet existants voient une bannière à leur prochaine connexion et ont **7 jours** pour activer la vérification en deux étapes, puis ne peuvent plus que l'activer. Prévenir les utilisateurs et leur transmettre `docs/runbooks/comptes-et-acces.md` avant de fusionner ; vérifier que `SMTP_HOST` est configuré (e-mail de réinitialisation) et que l'horloge du serveur est à l'heure (NTP).
- CI : nouveau job **`e2e`** requis (PostGIS de service, migrations, seeds, build, web et worker en arrière-plan, Playwright) ; durée indicative 10 à 15 min en parallèle de `quality`, à lire sur les premières exécutions ; artefact `playwright-report` (rapport HTML, traces et captures des échecs, journaux, compte rendu) conservé 14 jours. Dépendances de développement `@playwright/test` (Apache-2.0) et `@axe-core/playwright` (MPL-2.0, hors images et hors contrôle `--prod`). Aucune variable serveur nouvelle ; aucun effet sur le déploiement hormis le temps de CI.
- Migration **0080** (`forms.source`, `forms.xlsform_id_string`, `forms.attached_at`, index unique partiel) : additive, réversible.
- Aucune variable d'environnement nouvelle. `exceljs` (MIT, déjà présent dans le dépôt) devient une dépendance du worker d'ingestion.
- Migration **0081** (`report_templates.format` et `report_deliveries.formats` acceptent `pptx`) : élargissement de contraintes `CHECK`, sans réécriture de table. Le retour arrière remet les anciennes contraintes en `NOT VALID` sans supprimer de donnée. Aucune variable nouvelle.

## [1.3.0] - 2026-10-14

Carte interactive, confiance dans les chiffres, rapports programmés avec graphiques et PDF, passerelle de notifications multicanal, rédaction IA Azure OpenAI et Claude, sécurité, conservation des données, exploitation.

### Ajouté
- **Rédaction assistée, plusieurs fournisseurs** (ADR-0018) : Azure OpenAI (adresse de déploiement avec `api-version` ou API v1, en-tête `api-key`) et Anthropic Claude (API Messages) en plus du format compatible OpenAI (renommé `openai_chat`, l'ancien nom `chat_completions` reste accepté). Sortie structurée par schéma JSON strict, repli automatique si le serveur refuse un paramètre, reprises sur 429/5xx/529 et délais dépassés avec respect de `retry-after`, taille maximale de réponse et température réglables.
- **Administration › Paramètres › Intelligence artificielle** : configuration du fournisseur (aide et exemples par type, clé en écriture seule), bouton « Tester la connexion » (`POST /api/integrations/ai/provider/test`, requête synthétique sans donnée de projet, journalisée), et par projet : autorisation de l'IA et « Contexte pour la rédaction » FR/EN ajouté à la consigne système.
- **Contrôle des chiffres des brouillons IA** : les nombres absents des chiffres envoyés sont signalés (« Chiffres à vérifier : … ») et accepter un tel brouillon demande une confirmation, journalisée avec la liste.
- Consommation par appel : protocole, jetons d'entrée et de sortie, tentatives, durée et consigne système dans le journal des envois (`GET /api/integrations/ai/payload-logs`).
- Consigne de section configurable dans la mise en page du projet (`aiInstruction`) ; « Voir la charge utile » affiche aussi la consigne envoyée.
- Procédure `docs/runbooks/configurer-ia.md`.

### Modifié
- Consigne système neutre (rapport officiel de données, sans référence à la mobilité) : chiffres fournis uniquement, rien d'inventé ni d'extrapolé, formulation prudente, charge traitée comme des données et jamais comme des instructions.

### Corrigé
- Les alertes d'échec d'ingestion KoBo (R-KB-6) étaient mises en file `notifications.email` sans aucun consommateur : personne n'était prévenu. Le worker `core` les envoie désormais par e-mail, avec reprise si l'envoi échoue.

### Sécurité
- La clé d'IA est liée à l'origine de l'adresse : changer de domaine, de schéma ou de port sans fournir une nouvelle clé est refusé (`422 credentials_required`) ; la clé est masquée dans les messages d'erreur et les redirections ne sont pas suivies.
- Petits effectifs : une valeur calculée sur moins d'enregistrements que le seuil des tableaux de bord (`analytics.minCellSize`, 5 par défaut) n'est plus envoyée au fournisseur d'IA (`null`, `suppressed: true`).

### Exploitation
- Migration **0073** (`ai_providers` : `api_version`, `max_output_tokens`, `temperature`, conversion `chat_completions` → `openai_chat` ; `project_report_settings.ai_context` ; `report_ai_drafts.checks` ; `ai_payload_logs` : `protocol`, `system_prompt`, `input_tokens`, `output_tokens`, `attempts`, `latency_ms`). Réversible.
- Aucune variable d'environnement nouvelle. Le serveur doit pouvoir joindre en HTTPS l'adresse du fournisseur choisi (par exemple `*.openai.azure.com` ou `api.anthropic.com`).
- `SMTP_FROM` et `SMTP_SECURE` sont maintenant transmis aux conteneurs (`deploy/docker-compose.prod.yml`). **Sans `SMTP_HOST` configuré, aucun e-mail ne part** (alertes, workflow) : à vérifier sur le serveur.

### Ajouté — carte interactive
- Flux origine-destination réels (`GET /api/analytics/map/flows`) calculés depuis les indicateurs entrées/sorties configurés, petites cellules masquées, unités « étranger » configurables (`settings.analytics.map.abroadUnits`), épaisseur sur une échelle fixe de la période.
- Sélecteur de lecture sur la carte (Origines, Destinations, Entrées-Sorties, Alertes, Points actifs) ; arcs courbes fléchés (sorties en tirets) survolables et focalisables, infobulle chiffrée avec variation signée ; survol d'une région : ses flux mis en avant et fiche entrées/sorties/part/variation ; particules animées désactivables.
- Gestes (molette, glisser, double-clic, pincement, réinitialiser) ; points d'entrée par forme et surface proportionnelle au volume ; zoom sur le hub et encart réel cliquable ; halo d'alerte ; contexte géographique (terres voisines, villes) ; curseur avec histogramme, marqueurs d'alerte, vitesse et pas visibles ; vue « Flux » dans le tableau ; panneau d'un point avec 30 jours, dernière soumission et statut actif/silencieux.
- Jetons `--map-*` (clair, sombre, sombre automatique) : plus aucune couleur en dur dans `map.css`, contrastes corrigés.

### Ajouté — confiance dans les chiffres (ADR-0019, proposé)
- Gel des lots validés et publiés (composition et empreinte SHA-256, `dataset_snapshots`) ; une révision, suppression ou restauration KoBo touchant un lot gelé est conservée, journalisée et renvoie le lot en revue (« Modifié après validation »), avec notification aux relecteurs.
- Délai, complétude et doublons calculés à la normalisation (questions obligatoires et signature de doublon configurables) et exposés aux indicateurs ; règles de contrôle par formulaire (plage, obligatoire, format, valeur atypique) ; étiquettes de qualité, filtre « anomalies » et compteurs dans l'écran Validation.
- Traçabilité : versions de rapport et exports enregistrent les lots et l'empreinte de leur composition.

### Ajouté — rapports (ADR-0020, proposé)
- Graphiques Word natifs et modifiables (courbes, barres, secteurs, anneaux), repli en tableau ; données de graphique dans Excel.
- Comparaison N/N-1 (`{ind.CODE.prev}`, `.delta`, `.deltaPct`, `{period.prev.*}`) et boucle `{#alerts}`.
- Copie PDF par un service de conversion optionnel compatible Gotenberg (`PDF_CONVERTER_URL`, profil Compose `pdf`).
- Rapports programmés et diffusés par e-mail (calendrier, publication d'un lot, « Envoyer maintenant »), liens signés et temporaires au-delà de 8 Mo, historique des envois ; données provisoires seulement sur autorisation explicite ; rien n'est envoyé tant qu'un brouillon IA attend sa relecture.
- Catalogue des champs, modèle d'exemple téléchargeable, vérification d'un modèle avant dépôt ; textes et nombres des fichiers dans la langue du rapport.

### Ajouté — notifications (ADR-0021)
- Passerelle unique pour le workflow, les alertes, les échecs d'ingestion et les messages système ; canaux e-mail, Microsoft Teams, webhook signé, SMS (API compatible Twilio ou agrégateur local configurable) et WhatsApp Cloud API (modèles approuvés) — inactifs tant qu'ils ne sont pas configurés.
- Administration › Notifications (fournisseurs, modèles WhatsApp, heures calmes, plafond mensuel, délai d'escalade, envoi de test, journal) ; « Mes notifications » (numéro avec consentement et code de vérification, canaux par événement, résumé horaire ou quotidien).
- Escalade des alertes critiques non prises en charge, repli WhatsApp → SMS → e-mail, liens d'accusé de réception à usage unique ; destinataires de seuils par utilisateur ou par rôle.

### Ajouté — ergonomie
- Bandeau « Hors connexion » et actualisation au retour du réseau ; délai de 20 s (lecture) / 120 s (écriture) avec message clair et « Réessayer » ; squelettes après 200 ms et mention « Toujours en cours… » après 8 s.
- Administration : liste « Mise en route » avec l'état de chaque étape, création d'un projet, erreurs de validation affichées à côté du champ ; états vides adaptés au rôle avec une action.

### Ajouté — exploitation
- Sauvegarde quotidienne `deploy/scripts/backup.sh` (vérifiée, copie hors serveur chiffrée, rétention, signal de vie) et test de restauration `deploy/scripts/restore-test.sh`.
- Santé réelle du worker (`/health` : base et pg-boss ; `/health/details` protégé) ; Dependabot ; `pnpm audit` en CI (non bloquant) ; test de charge sans dépendance (`scripts/loadtest/`) ; runbooks supervision, test de charge, notifications, PDF, rapports programmés, qualité des données, suppression et droit d'accès, contexte de la carte.

### Modifié
- Lecture des données : colonne générée `submissions.observed_on` et index dédiés (migration 0079) ; recalcul nocturne par indicateur ; calculs identiques simultanés partagés ; export Excel en écriture continue (`EXPORT_MAX_ROWS`).
- Migrations protégées par `lock_timeout` (5 s) et `statement_timeout` (15 min) ; règle « expand/contract » dans `CLAUDE.md`.
- `alert_notifications` devient un historique en lecture seule ; un seul client SMTP.

### Sécurité et données personnelles (ADR-0022, proposé)
- Garde unique des appels sortants (KoBo, DHIS2, IA, notifications) : HTTPS, adresses privées refusées après résolution DNS (sauf hôtes autorisés), redirections jamais suivies.
- Jeton KoBo et secret DHIS2 liés à l'origine de l'URL ; contrôle du projet à la mise à jour d'une cible d'export ; modèles de rapport plafonnés (taille lue, 1000 entrées, 50 Mo décompressés).
- Petits effectifs masqués côté serveur pour rapports, IA et exports (suppression secondaire).
- Conservation par projet et purge quotidienne auditée (contenus remplacés ou supprimés dans KoBo : 180 j ; journaux IA : 365 j ; notifications : 90 j ; minimisation optionnelle) ; demande d'accès ou d'effacement par identifiant KoBo ; corps des webhooks hors des tâches pg-boss ; copie quotidienne optionnelle du journal d'audit.

### Exploitation (à faire au déploiement de cette version)
- Migrations **0075 à 0079** appliquées automatiquement après la sauvegarde. La 0079 réécrit `submissions` (quelques secondes sur la démo ; si `lock timeout`, relancer le déploiement).
- **Avant la fusion**, sur le serveur : `OUTBOUND_ALLOWED_PRIVATE_HOSTS` si le KoBo de l'OIM est interne ; vérifier `SMTP_HOST`. Variables facultatives (toutes ont un défaut) : `PDF_CONVERTER_URL`, `PDF_CONVERTER_TIMEOUT_SECONDS`, `REPORT_MAIL_ATTACH_MAX_MB`, `REPORT_LINK_TTL_HOURS`, `GOTENBERG_MEM_LIMIT`, `ALLOW_INSECURE_OUTBOUND`, `AUDIT_EXPORT_DIR` (+ volume), `RETENTION_PURGE_CRON`, `PG_*`, `DB_SHM_SIZE`, `WORKER_STATEMENT_TIMEOUT`, `WORKER_MAX_OLD_SPACE_MB`, `WORKER_HEALTH_TOKEN`, `EXPORT_MAX_ROWS`, `MIGRATION_LOCK_TIMEOUT`, `MIGRATION_STATEMENT_TIMEOUT`, `LOG_MAX_SIZE`, `LOG_MAX_FILE`.
- **Après** : `DEMO_SEED=1 pnpm db:seed-demo` (symboles de la carte, indicateurs de qualité) ; retraiter les formulaires réels pour calculer la qualité sur l'historique ; recréer `db` dans un créneau calme pour les réglages PostgreSQL ; installer le cron de `backup.sh` ; épingler `PGBOUNCER_IMAGE`.

## [1.2.0] - 2026-10-13

Préparation du branchement KoBo réel de l'OIM, livraison continue et base documentaire pérenne. PR #2 et #3, commits de pipeline du 13 oct.

### Ajouté
- **Console KoBo** : état « À tester » et bouton « Tester la connexion » utilisable ; génération et renouvellement du secret du webhook, avec les réglages REST Service à coller dans KoBo ; par formulaire : correspondance des champs (date, région, district, commune, site, GPS, effectif, attributs), champs personnels exclus, synchronisation du schéma, retraitement, rattrapage complet.
- **Regroupement automatique en lots** : règle par projet (jour, semaine ou mois ; par formulaire, site ou sans découpage), tâche `core.datasets.batch` toutes les 15 min, bouton « Regrouper maintenant », lots de suite pour les arrivées tardives (ADR-0012).
- **Géographie › Référentiel** : import des unités (CSV/JSON, essai à blanc), des frontières (GeoJSON COD-AB), des sites ; résumé de couverture.
- **Réconciliation KoBo** quotidienne : suppressions, `_validation_status`, révisions manquantes (ADR-0010).
- **Exclusion des données personnelles** avant stockage (`normalisation.excludeFields`, ADR-0011).
- Lecture des groupes répétés via `count()`, `first()`, `sum()`.
- Base documentaire : `CLAUDE.md`, `.claude/agents/` (7 agents), `docs/architecture.md`, `docs/design-system.md`, `docs/decisions/` (17 ADR), `docs/runbooks/`, `docs/roadmap.md`, `docs/README.md`, ce journal, gabarit de PR.
- **Livraison continue** (Saturin) : images `web`, `worker`, `tools` publiées sur GHCR par commit de `main`, déploiement automatique après CI réussie avec sauvegarde, migrations et sondes de santé (ADR-0017).

### Modifié
- Rattrapage KoBo : curseur sauvegardé page par page, reprise après interruption, arrêt avant l'expiration de la tâche.
- Une soumission modifiée dans KoBo remplace la précédente au lieu de créer un doublon ; vue `analytics_observations` et compteurs limités aux lignes utilisables.
- Code de site inconnu : la soumission part en quarantaine.
- Procédures `kobo-go-live` et `geo-reference-import` déplacées dans `docs/runbooks/` (`kobo-jour-j.md`, `import-referentiel-geo.md`).
- Version unique du produit dans tous les `package.json` : 1.2.0.

### Corrigé
- Le bouton « Tester la connexion » restait désactivé après la saisie d'un jeton.
- Un refus (403) sur un seul formulaire arrêtait la synchronisation de tous les formulaires.
- Vocabulaire d'état du connecteur différent entre l'écran et le serveur.

### Sécurité
- Le secret du webhook ne peut plus être une valeur de modèle (`not-configured`) ni faire moins de 16 caractères ; le secret généré en base prime sur la variable d'environnement.
- Respect de `Retry-After` (429/503) vers KoBo.

### Exploitation
- **La fusion sur `main` déclenche le déploiement** : ajouter `DATASET_BATCHING_CRON` au serveur si une valeur autre que le défaut est voulue, avant la fusion.
- Migrations **0070** (cycle de vie des soumissions, vues analytiques) et **0072** (règles de regroupement) : appliquées par le déploiement automatique, après sa sauvegarde.
- Nouvelle variable facultative `DATASET_BATCHING_CRON` (vide = toutes les 15 min, `off` = à la demande).
- Si `KOBO_WEBHOOK_SECRET` fait moins de 16 caractères, générer un secret dans la console après déploiement.
- Instance de démo : relancer `DEMO_SEED=1 pnpm db:seed-demo` (libellés de lots neutres, historique des lots).

## [1.1.0] - 2026-10-13

Corrections de l'audit de la démonstration du 9 octobre. PR #1.

### Ajouté
- `DEMO_MODE` : badge « Environnement de démonstration », pas de durée relative sur des données synthétiques (ADR-0009).
- Validation : colonnes métier dans Enregistrements, historique des lots (transitions), noms des acteurs.
- Rapports : suivi de génération (« Génération en cours… », « Rapport prêt »), historique tous formats, ligne « Base : lots validés et publiés (X soumissions) ».
- Squelette de chargement de la carte ; effectif par site dans l'Enquête santé.

### Corrigé
- Administration › Géographie plantait quand un libellé en quarantaine n'avait pas de suggestions.
- Libellés en mauvaise langue (l'API suivait la préférence enregistrée au lieu de la langue affichée).
- Débordement horizontal sur mobile ; compteur de la carte lié au jour affiché ; nom accessible « Validation2 ».

### Sécurité
- `method="post"` sur les formulaires d'authentification ; `Permissions-Policy` ; CSP en `Report-Only` ; modèle Apache HSTS et `ServerTokens Prod`.

### Exploitation
- `DEMO_MODE=true` sur l'instance de démonstration ; relancer `db:seed-demo` et `seed-demo-users.ts` (noms fictifs, mots de passe inchangés) ; inclure `deploy/apache/security-headers.conf`.

## [1.0.0] - 2026-10-09

Première version complète, déployée en démonstration sur données synthétiques (reconstituées à partir du rapport « Round 1 Mahajanga »).

### Ajouté
- Monorepo, CI (lint, typecheck, migrations, tests PostGIS, build, licences, images Docker), déploiement Docker Compose sur serveur partagé derrière Apache.
- Utilisateurs, rôles, sessions, journal d'audit lisible.
- Ingestion KoBo (webhook, rattrapage), schémas dynamiques, géographie et quarantaine.
- Workflow de validation mission ↔ siège, commentaires.
- Indicateurs, agrégats, tableau de bord, carte, Points de suivi, Enquête santé, seuils et alertes.
- Rapports Word/Excel à partir de modèles, IA optionnelle, couche d'export (DHIS2).
- Écrans reconstruits à partir de la maquette `docx/mdp-v2.html` ; jeu de démonstration et un compte par rôle.

[Non publié]: https://github.com/CARE-BUSINESS-CONSULTING/oim-madagascar/compare/v1.3.0...HEAD
[1.3.0]: https://github.com/CARE-BUSINESS-CONSULTING/oim-madagascar/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/CARE-BUSINESS-CONSULTING/oim-madagascar/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/CARE-BUSINESS-CONSULTING/oim-madagascar/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/CARE-BUSINESS-CONSULTING/oim-madagascar/releases/tag/v1.0.0
