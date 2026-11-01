# Journal des modifications

Toutes les évolutions notables de MDP. Format : [Keep a Changelog](https://keepachangelog.com/fr/1.1.0/), versionnage : [SemVer](https://semver.org/lang/fr/) (règles du projet : `docs/decisions/0014-versionnage-semantique.md`). Chaque PR ajoute ses entrées sous « Non publié » ; la publication suit `docs/runbooks/publier-une-version.md`.

Rubriques : **Ajouté**, **Modifié**, **Corrigé**, **Sécurité**, **Retiré**, et **Exploitation** (ce que l'exploitant doit faire en déployant : variables, scripts, migrations).

## [Non publié]

### Ajouté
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
- `verifyMfa()` ne répond plus `501` : le second facteur est opérationnel (voir « Ajouté »). Une session dont le second facteur est attendu n'a aucun droit et ne glisse pas ; l'enrôlement ferme les autres sessions de l'utilisateur, la réinitialisation par un administrateur les ferme toutes.

### Modifié
- `packages/shared` : `REPORT_FORMATS` compte `pptx` (`ReportFormat`), périmètre `data-core` informé.
- Page de connexion : `mfaRequired` redirige vers l'étape du code au lieu d'afficher « non disponible » ; les gardes de l'interface envoient une session en attente vers `/login/mfa` et un utilisateur obligé non enrôlé vers `/account/security?required=1`.
- Un graphique `{chart.pie.A+B}` n'est plus une erreur « un seul indicateur » ; les doublons et le trop grand nombre de séries restent refusés.

### Exploitation
- Migration **0084** (`user_mfa`, `mfa_recovery_codes`, `trusted_devices`, `users.mfa_grace_started_at`) : additive, réversible (le retour arrière remet `users.mfa_enabled` à faux : les facteurs enrôlés sont perdus).
- Variables nouvelles, toutes avec défaut (à poser dans `deploy/.env` seulement pour s'en écarter) : `MFA_ISSUER` (`MDP`), `MFA_REQUIRED_ROLES` (`administrator,hq_reviewer,regional_reviewer,project_manager` ; un rôle inconnu de la version est ignoré), `MFA_GRACE_DAYS` (`7`), `MFA_TRUSTED_DEVICE_DAYS` (`30`) ; reprises dans `deploy/docker-compose.prod.yml`.
- **Impact à la fusion** : les administrateurs, validateurs et chefs de projet existants voient une bannière à leur prochaine connexion et ont **7 jours** pour activer la vérification en deux étapes, puis ne peuvent plus que l'activer. Prévenir les utilisateurs et leur transmettre `docs/runbooks/comptes-et-acces.md` avant de fusionner ; vérifier que `SMTP_HOST` est configuré (e-mail de réinitialisation) et que l'horloge du serveur est à l'heure (NTP).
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
