# MDP — Audit de sécurité applicative avant les échanges interinstitutionnels (ordre de mission DG §4)

- **Auteur :** agent `security-engineer` (contrôle indépendant). **Date :** 14 novembre 2026.
- **Base lue :** répertoire de travail de la branche `feature/mdh-passe-1` au 14 nov. 2026. Aucune commande git n'a été exécutée par cet audit : le SHA n'a pas été relevé ici (les documents voisins citent `b1cf1b0`).
- **Nature :** lecture du code. **Aucun test n'a été exécuté** (pas d'exécution de commandes dans cette session) ; aucun serveur, aucune instance DHIS2, aucune donnée réelle consultés. Les faits serveur cités viennent de `docs/mission-dhis2/infra/inventaire-outils.md` (constats de Saturin du 7 nov. 2026) et sont signalés comme tels.
- **Ne répète pas** les écarts fonctionnels du connecteur DHIS2 déjà décrits dans `docs/mission-dhis2/dhis2/audit-connecteur.md` (AUD-01 à AUD-18) ni les écarts d'exploitation de l'inventaire (C1–C3, M1–M10, m1–m9) : ils sont cités par leur identifiant quand ils aggravent un constat.
- **Propriétaires** : agents du §7 de `CLAUDE.md`. Cet audit ne modifie aucun code ; les corrections sont découpées en lots dans [`plan-correction.md`](plan-correction.md).

Légende de preuve : **[Vérifié]** = constaté dans le code cité (fichier:ligne) ; **[Hypothèse]** = déduction plausible non démontrée (comportement d'exécution, configuration serveur, bibliothèque tierce), à confirmer par le test proposé.

Barème : **Critique** = exploitable sans privilège, compromission de données ou de l'instance nationale ; **Élevé** = exploitable avec un privilège courant ou un seul compte compromis, impact sur l'intégrité des données nationales, les secrets ou le réseau interne ; **Moyen** = exploitation conditionnelle ou impact limité ; **Faible** = défense en profondeur, hygiène.

---

## 1. Synthèse

**Aucun constat Critique n'a été vérifié dans le code.** Les fondations sont solides (sessions serveur hachées, `can()` côté serveur sur toutes les routes échantillonnées, garde SSRF pour KoBo/DHIS2/IA, secrets chiffrés AES-256-GCM, CSP à nonce, audit en écriture seule). Les risques principaux sont : un **contournement complet de la garde SSRF par la passerelle de notifications**, une **gouvernance de l'envoi national reposant sur un seul administrateur sans second facteur imposé**, et l'**impossibilité de faire tourner la clé maîtresse** qui protégera les identifiants DHIS2 nationaux.

| Gravité | ID | Constat | Preuve | Propriétaire |
|---|---|---|---|---|
| Élevé | SEC-01 | La passerelle de notifications appelle des URL saisies par un administrateur avec le `fetch` global : ni contrôle d'adresse privée, ni DNS, redirections suivies (méthode et corps conservés en 307/308). Contourne ADR-0022. | [Vérifié] | workflow-reports (worker `core`) + data-core (validation à l'enregistrement) |
| Élevé | SEC-02 | Le second facteur n'est imposé à aucun rôle par défaut (`MFA_REQUIRED_ROLES=""`), y compris administrateur, alors qu'un administrateur seul peut configurer et activer l'envoi vers DHIS2. | [Vérifié] code ; valeur serveur : constat Saturin | data-core (garde-fou) ; DG + Saturin (réglage) |
| Élevé | SEC-03 | Activation de l'envoi réel, changement d'URL et de secret d'une cible DHIS2 : un seul acteur, sans ré-authentification, sans second approbateur, sans référence de décision ; `liveEnabled` accepté dès la création. | [Vérifié] | data-core (schéma) + workflow-reports (logique) + frontend (console) |
| Élevé | SEC-04 | `SECRET_KEY` unique, sans version de clé ni procédure de rotation : la changer détruit les identifiants DHIS2/KoBo/IA, **tous les seconds facteurs TOTP** et les codes de secours ; une fuite de la clé ne peut donc pas être corrigée. | [Vérifié] | data-core, puis workflow-reports et ingestion |
| Moyen | SEC-05 | Corps de requête non bornés (`parseBody`, `formData()`, `req.text()`), y compris sur la connexion non authentifiée : saturation mémoire du conteneur `web` (512 Mo). | [Vérifié] code ; [Hypothèse] absence de limite Apache globale | data-core, workflow-reports ; devops-sre (Apache) |
| Moyen | SEC-06 | Infobulle ECharts du graphique en anneau : libellés de catégorie insérés en HTML sans échappement. Atténué par la CSP (scripts bloqués) tant que `CSP_REPORT_ONLY=false`. | [Vérifié] code ; [Hypothèse] chemin de la donnée | frontend |
| Moyen | SEC-07 | Garde sortante : rebinding DNS entre la vérification et la connexion (risque résiduel documenté, non traité). | [Vérifié] | data-core |
| Moyen | SEC-08 | La case « MFA requise » de la politique d'authentification est enregistrée mais n'est lue par aucun code : fausse assurance. | [Vérifié] | data-core + frontend |
| Moyen | SEC-09 | Jetons partenaires : sans échéance par défaut, non révoqués au départ de leur créateur ; le jeton en `?key=` est écrit dans le journal d'accès Apache. | [Vérifié] code ; [Hypothèse] format de journal du serveur | data-core ; devops-sre (Apache) |
| Moyen | SEC-10 | Aucun quota sur la création de tâches d'export ; « Réessayer » force la tâche (`force: true`) : envois répétés possibles vers l'instance DHIS2. | [Vérifié] | workflow-reports |
| Moyen | SEC-11 | Conservation : `sessions` (IP, navigateur), `feed_access_log` (IP), `rate_limits`, `trusted_devices` ne sont jamais purgés. | [Vérifié] | data-core |
| Moyen | SEC-12 | Les champs personnels exclus (`normalisation.excludeFields`) peuvent être réduits par un chef de projet (`form:map`) : réintroduction de données personnelles sans second regard. | [Vérifié] | ingestion ; décision DG / privacy-officer |
| Faible | SEC-13 | Le jeton de session n'est pas renouvelé lors de la validation du second facteur. | [Vérifié] | data-core |
| Faible | SEC-14 | Adresse IP d'audit falsifiable sur les liens signés de rapports (première valeur de `X-Forwarded-For`). | [Vérifié] | workflow-reports |
| Faible | SEC-15 | Métadonnées d'un site (nom, coordonnées) lisibles sans filtre de pays ni de projet par tout lecteur d'un indicateur. | [Vérifié] | analytics |
| Faible | SEC-16 | SQL brut construit par concaténation avec échappement manuel des apostrophes. | [Vérifié] | analytics |
| Faible | SEC-17 | CSRF : une requête mutante sans `Origin` ni `Sec-Fetch-Site` est acceptée. | [Vérifié] | data-core |
| Faible | SEC-18 | Pas de garde-fou d'environnement de production : cookie `Secure` dépendant d'`APP_BASE_URL`, `ALLOW_INSECURE_OUTBOUND=true` et `CSP_REPORT_ONLY=true` acceptés sans alerte. | [Vérifié] | data-core |
| Faible | SEC-19 | Les non-administrateurs ayant `export:run` reçoivent la configuration complète des cibles (URL, nom d'utilisateur, 4 derniers caractères du secret). | [Vérifié] | workflow-reports |
| Faible | SEC-20 | La consultation JSON de la charge d'une tâche n'est pas auditée (seul le téléchargement l'est). | [Vérifié] | workflow-reports |
| Faible | SEC-21 | Le journal d'erreur 500 contient `err.message`, qui peut porter une valeur saisie. | [Vérifié] | data-core |
| Faible | SEC-22 | Verrouillage de compte déclenchable par un tiers connaissant l'adresse e-mail. | [Vérifié] | data-core (compromis à documenter) |
| Faible | SEC-23 | Redirection après connexion : caractères de contrôle non filtrés dans `next`. | [Hypothèse] | frontend |

Correction de l'inventaire (pour l'orchestrateur) : `inventaire-outils.md` §1.7 indique « `RETENTION_PURGE_CRON` vide par défaut ». Le code planifie la purge à `23 3 * * *` quand la variable est vide (`apps/worker/src/maintenance.ts:29`) : la purge **tourne** par défaut.

---

## 2. Constats détaillés

### SEC-01 — SSRF par la passerelle de notifications (Élevé) [Vérifié]

**Preuve**
- `apps/worker/core/gateway/adapters.ts:237` : `const f = deps.fetchImpl ?? (globalThis.fetch ...)` ; `apps/worker/core/index.ts:43` construit les adaptateurs **sans** `fetchImpl` : en production, c'est le `fetch` global non gardé.
- `apps/worker/core/gateway/http.ts:25` : appel sans `redirect: "manual"` → redirections suivies par défaut.
- URL et requête fixées par l'administrateur : webhook `settings.url` (`adapters.ts:95-104`), SMS HTTP JSON `url`, `method`, `headers`, `bodyTemplate` (`adapters.ts:156-173`), Twilio `baseUrl` (`adapters.ts:131`), Teams `secrets.url` (`adapters.ts:64-66`).
- Validation à l'enregistrement limitée au préfixe `https://` : `packages/shared/src/notifications.ts:284` (`httpsUrl`), `:291`, `:293`, `:302-303` ; aucun appel à `assertOutboundUrl` dans `packages/db/src/notification-channels.ts` (recherche du 14 nov.).
- ADR-0022 (`docs/decisions/0022-retention-et-minimisation.md:10`) décrit exactement ce défaut comme corrigé « pour KoBo, DHIS2 et l'IA » ; la passerelle (ADR-0021) n'a pas été raccordée à la garde unique.

**Scénario d'exploitation réaliste** : un compte administrateur (`settings:manage`) compromis — plausible tant que SEC-02 n'est pas corrigé — crée un canal « SMS HTTP JSON » vers `https://hôte-public-contrôlé/` qui répond `307 Location: http://172.17.0.1:80/...` (passerelle Docker vers l'hôte partagé) ou `http://169.254.169.254/...` (métadonnées du fournisseur, si présentes). En 307, `fetch` rejoue la méthode et le corps JSON (modèle libre) vers la cible interne. « Tester le canal » (`apps/web/app/api/(core)/core/notifications/channels/[id]/test/route.ts:10-11`) déclenche l'envoi à la demande ; le code d'erreur du fournisseur (32 caractères, `http.ts:45-52`) remonte dans l'historique des envois : lecture partielle de la réponse. Les autres applications du serveur partagé (inventaire §1.1, inconnues) et le `worker` lui-même (`/health/details`, port 3001) deviennent atteignables. Les en-têtes personnalisés du canal (pouvant contenir le secret via `{{secret}}`, `adapters.ts:159,167`) suivent la redirection vers une autre origine [Hypothèse : comportement d'undici, qui ne retire que `authorization`, `cookie` et `proxy-authorization`].

**Correctif proposé**
1. Worker : construire les adaptateurs avec `createGuardedFetch({ label: "Notification channel URL" })` (`@mdp/db`), qui impose HTTPS, contrôle DNS et refuse toute redirection ; adapter le type `FetchLike` de `gateway/http.ts`.
2. Enregistrement : appeler `assertOutboundUrl` sur `settings.url`, `settings.baseUrl` et `secrets.url` (Teams) dans `createChannel`/`updateChannel` (`packages/db/src/notification-channels.ts:145`, `:178`), réponse `422 outbound_refused`.
3. Restreindre `HttpJsonSmsAdapter` aux en-têtes non sensibles par défaut (liste d'en-têtes interdits : `host`, `cookie`, `x-forwarded-*`).

**Propriétaires** : workflow-reports (`apps/worker/core`), data-core (`packages/db/src/notification-channels.ts`).
**Test de non-régression** : (a) adaptateur avec un `fetch` factice qui reçoit l'URL `https://127.0.0.1/` ou un nom résolu en `10.0.0.5` (lookup injecté) → `DeliveryError` « outbound_refused », aucun appel ; (b) réponse `307` → échec non suivi ; (c) `PATCH /api/core/notifications/channels/:id` avec `url: "https://169.254.169.254/"` → 422 `outbound_refused` ; (d) test de construction : `buildChannelAdapters()` n'utilise jamais `globalThis.fetch` (espion).

---

### SEC-02 — Second facteur non imposé aux rôles privilégiés (Élevé) [Vérifié code ; valeur serveur rapportée]

**Preuve** : `packages/shared/src/env.ts:47` (`MFA_REQUIRED_ROLES` défaut `""`) ; l'obligation n'est appliquée que si le rôle est listé (`packages/db/src/http.ts:213-217`, `packages/db/src/mfa.ts:60-73`). Constat Saturin du 7 nov. (inventaire §1.7, M1) : variable vide en production par décision DG. Le rôle administrateur détient `connector:manage` et `settings:manage` (`packages/shared/src/permissions.ts:28-34`, `:133`).

**Scénario** : mot de passe administrateur obtenu par hameçonnage ou réutilisation → l'attaquant, sans second facteur, change l'URL d'une cible DHIS2 et son secret, coche `liveEnabled` (SEC-03), crée un canal de notification (SEC-01), crée un jeton partenaire sans échéance (SEC-09) et désactive les seuils. La limitation de débit de connexion (10 / 5 min par compte et par IP, `env.ts:39-40`) ne protège pas d'un mot de passe déjà connu.

**Correctif** : (1) décision DG puis réglage Saturin `MFA_REQUIRED_ROLES=administrator,project_manager` au minimum, **avant toute saisie d'identifiants DHIS2 nationaux** (dépend de M2 : SMTP pour les réinitialisations) ; (2) côté code, en production (`NODE_ENV=production` et `DEMO_MODE=false`), journaliser au démarrage un avertissement `mfa_not_required_for_administrators` et l'exposer dans `/api/health` détaillé ; (3) exiger un second facteur actif pour les actions de SEC-03, même si le rôle n'est pas listé (voir SEC-03).

**Propriétaires** : data-core (garde-fou, `packages/shared/src/env.ts`, `packages/db/src/http.ts`) ; DG (décision), Saturin (réglage).
**Test** : avec `MFA_REQUIRED_ROLES=administrator` et délai de grâce écoulé, un administrateur sans facteur reçoit `403 mfa_enrolment_required` sur `PATCH /api/integrations/export-targets/:id` (test d'intégration existant à étendre à cette route).

---

### SEC-03 — Envoi national contrôlé par une seule personne, sans ré-authentification (Élevé) [Vérifié]

**Preuve**
- `liveEnabled` accepté à la création (`packages/shared/src/integrations.ts:180`, écrit `apps/worker/integrations/src/export/service.ts:177`) et à la modification (`integrations.ts:194`, `service.ts:235`), sous la seule permission `connector:manage` (`apps/web/app/api/(integrations)/integrations/export-targets/[id]/route.ts:17-21`).
- Changement d'URL + nouveau secret dans la même requête accepté (`service.ts:216-230`) : la liaison secret/origine empêche la réutilisation de l'**ancien** secret, pas la redirection volontaire des données vers un autre hôte.
- Aucune ré-authentification (mot de passe ou code TOTP récent) ni référence de décision ; l'audit enregistre l'auteur (`service.ts:244-255`), ce qui est une détection, pas une prévention.
- Une fois la cible activée, tout `country_analyst` du projet peut lancer un envoi réel (`permissions.ts:53` : `export:run` ; `service.ts:410`).
- Aggravants déjà documentés : AUD-01 (`retractRemoved` vrai par défaut : suppressions DHIS2), HLD §5.4.

**Scénario** : session administrateur volée (poste partagé, pas de MFA) ou erreur de manipulation : bascule de l'URL du laboratoire vers l'instance nationale avec un PAT national, `liveEnabled: true`, puis un analyste lance « Envoyer » ; avec AUD-03 (registre non lié à l'instance) et AUD-01, des valeurs sont écrites **et supprimées** dans DHIS2 national sans décision EXT-08/EXT-09.

**Correctif**
1. Schéma (migration additive) : `export_targets.live_decision_ref text NULL`, `live_requested_by uuid NULL`, `live_approved_by uuid NULL`, `live_approved_at timestamptz NULL`.
2. Logique : `liveEnabled` refusé à la création ; passage à `true` en deux temps (demande par A, approbation par B ≠ A, tous deux `connector:manage`), avec `live_decision_ref` obligatoire ; tout changement d'origine de `baseUrl` ou de secret remet `liveEnabled=false` et efface l'approbation.
3. Ré-authentification récente (« step-up ») exigée pour : activer l'envoi réel, changer URL/secret, activer `retractRemoved` — code TOTP ou mot de passe vérifié il y a moins de 5 min (nouveau champ de session `reauth_at`, ou paramètre `confirmCode` vérifié par `verifyTotp`).
4. Console : écran d'approbation et bandeau « envoi réel actif, approuvé par … ».

**Propriétaires** : data-core (migration, schéma zod), workflow-reports (service et routes), frontend (console `features/admin/export`).
**Test** : (a) `POST export-targets` avec `liveEnabled: true` → 422 ; (b) demande et approbation par le même utilisateur → 403 `four_eyes` ; (c) changement d'origine après approbation → `liveEnabled=false` relu ; (d) `POST export-jobs {mode: live}` sur une cible non approuvée → 409 `live_disabled` ; (e) sans ré-authentification récente → 403 `reauth_required`.

---

### SEC-04 — Clé maîtresse unique, non versionnée, non rotative (Élevé) [Vérifié]

**Preuve** : trois dérivations HKDF du même `SECRET_KEY`, chacune avec un préfixe de version figé `v1` et aucune clé précédente acceptée :
- identifiants d'export DHIS2 et clé IA : `apps/worker/integrations/src/crypto.ts:9-13`, `:23-28` ;
- secrets des canaux, numéros, **secrets TOTP** (`packages/db/src/mfa.ts:196`) et **codes de secours** (HMAC, `mfa.ts:139`, `:278`) : `packages/db/src/secrets.ts:9-13`, `:32-34` ;
- jeton KoBo : `apps/worker/ingestion/src/crypto.ts:5-8` (séparateur `.` et non `:` : trois formats différents) ;
- liens de rapports : `apps/worker/integrations/src/reports/links.ts:15-17`.
Documentation : « Rotating `SECRET_KEY` makes stored secrets unreadable: re-enter them » (`docs/api/integrations.md:374`) ; `docs/runbooks/reprise-apres-sinistre.md:71`. Aucune mention de la perte des seconds facteurs.

**Scénario** : fuite de `deploy/.env` (copie hors serveur non prouvée, inventaire M9 ; sauvegardes en clair sur le même disque, C2). L'équipe doit choisir entre garder une clé compromise (les secrets DHIS2/KoBo des sauvegardes deviennent déchiffrables) ou la changer en désactivant d'un coup le TOTP de tous les utilisateurs et en ressaisissant tous les identifiants. En pratique la clé ne sera pas changée.

**Correctif** : trousseau versionné dans `packages/db/src/secrets.ts` : format `v2:<kid>:iv:tag:ct`, `SECRET_KEY` (courante) + `SECRET_KEY_PREVIOUS` (lecture seule), lecture des formats `v1` existants, vérification HMAC des codes de secours sous les deux clés ; script de rechiffrement idempotent et audité (`packages/db/scripts/rekey-secrets.ts`) ; puis adoption par `integrations/crypto.ts`, `links.ts` et `ingestion/crypto.ts`. Runbook « rotation des secrets » (procédure, ordre, retour arrière). Rotation des **identifiants DHIS2** : PAT à échéance (≤ 90 jours) côté DHIS2, rappel par notification 14 jours avant (date d'échéance saisie sur la cible).

**Propriétaires** : data-core (trousseau, script, runbook), workflow-reports et ingestion (adoption).
**Test** : chiffrer sous K1, configurer `SECRET_KEY=K2`, `SECRET_KEY_PREVIOUS=K1` → déchiffrement OK, TOTP vérifié, code de secours accepté ; après rechiffrement, retirer K1 → tout reste lisible ; un format `v1` hérité reste lisible.

---

### SEC-05 — Corps de requête non bornés (Moyen) [Vérifié ; limite Apache : Hypothèse]

**Preuve** : `parseBody` / `parseOptionalBody` lisent tout le corps (`packages/db/src/http.ts:133-154`) ; la connexion non authentifiée l'appelle avant toute limite (`apps/web/app/api/(core)/core/auth/login/route.ts:8`) ; `report-templates/validate` appelle `formData()` sans `readBodyLimited` et **avant** le contrôle de permission (`apps/web/app/api/(integrations)/integrations/report-templates/validate/route.ts:16-20`, la vérification `content-length` est contournée par un envoi `chunked`) ; Twilio lit `req.text()` puis mesure (`apps/web/app/api/(core)/core/notifications/webhooks/twilio/[id]/route.ts:20-21`). Le vhost du dépôt n'a aucun `LimitRequestBody` (`deploy/apache/oim-madagascar.conf:7-15`) ; seule la limite du webhook KoBo est constatée par Saturin.

**Scénario** : quelques requêtes `POST /api/core/auth/login` de plusieurs centaines de Mo en `Transfer-Encoding: chunked` → dépassement des 512 Mo du conteneur `web`, redémarrage, indisponibilité de la plateforme pour tous (y compris le webhook KoBo, ce qui déclenche le rattrapage).

**Correctif** : limite par défaut dans `parseBody`/`parseOptionalBody` (1 Mio, paramètre optionnel pour les imports géographiques bornés explicitement) via `readBodyLimited` ; `validate` : permission d'abord, puis `readBodyLimited` ; webhooks Twilio/WhatsApp : `readBodyLimited`. Apache : `LimitRequestBody` global (ex. 12 Mio) et `RequestReadTimeout`.
**Propriétaires** : data-core (`http.ts`, routes `(core)`), workflow-reports (route `validate`), devops-sre/Saturin (Apache).
**Test** : flux `chunked` de 5 Mio sur `/api/core/auth/login` → 422/413 sans dépasser la limite en mémoire (compteur d'octets lus) ; `validate` sans session → 401 avant lecture du corps.

---

### SEC-06 — Injection HTML dans l'infobulle du graphique en anneau (Moyen) [Vérifié ; chemin de la donnée : Hypothèse]

**Preuve** : `apps/web/features/dashboards/charts/options.ts:188-189` renvoie `${p.name}: …` comme HTML d'infobulle (rendu HTML par défaut d'ECharts) ; `p.name` vient de `localized(p.label, …, p.x)` (`options.ts:204`), c'est-à-dire du libellé ou de la **valeur brute** d'une catégorie. Les autres formateurs ne renvoient que des nombres (`:92`, `:145`, `:166`, `:202`, `:230`, `:237`). Aucun `dangerouslySetInnerHTML` dans `apps/web` (recherche du 14 nov.).
**Atténuation existante** : CSP à nonce et `strict-dynamic` sans `unsafe-inline` pour les scripts (`apps/web/features/shell/csp.ts:36`) : les gestionnaires `onerror=` sont bloqués. Elle tombe si `CSP_REPORT_ONLY=true` (`packages/shared/src/env.ts:57-61`).
**Scénario** [Hypothèse] : un enquêteur (ou quiconque peut soumettre au formulaire KoBo) saisit dans une question ventilée une valeur `<img src=x onerror=…>` ou un lien `<a href=…>Session expirée, reconnectez-vous</a>` ; l'analyste survole l'anneau : injection de balisage (hameçonnage) ; exécution de script si la CSP est passée en rapport seul.
**Correctif** : échapper `p.name` (fonction `escapeHtml` locale ou `echarts.format.encodeHTML`) ; test qui interdit tout formateur renvoyant une chaîne non échappée.
**Propriétaire** : frontend. **Test** : rendu de `donutOption` avec un point `x = "<b>x</b>"` → la chaîne du formateur contient `&lt;b&gt;`.

---

### SEC-07 — Rebinding DNS dans la garde sortante (Moyen) [Vérifié]

**Preuve** : `packages/db/src/outbound.ts:203` (« DNS rebinding between the two lookups is not prevented ») ; `resolveOutboundUrl` résout (`:212`) puis `fetch` résout à nouveau (`:249`).
**Scénario** : un administrateur malveillant ou compromis configure une cible DHIS2 / IA / KoBo sur un nom dont le DNS alterne IP publique et `10.x`/`127.0.0.1` (TTL 0) ; la seconde résolution atteint un service interne. Les redirections restant interdites, l'impact est une requête aveugle vers l'interne avec l'en-tête d'autorisation de la cible (sans valeur pour l'attaquant). Avant les identifiants nationaux, à fermer.
**Correctif** : épingler l'adresse validée pour la connexion (agent undici avec `connect.lookup` qui renvoie l'adresse déjà contrôlée, en conservant le nom pour SNI et la vérification TLS) ; à défaut, filtrage des sorties du `worker` au niveau réseau (inventaire m8).
**Propriétaire** : data-core ; devops-sre/Saturin (filtrage réseau). **Test** : `lookup` injecté qui renvoie une IP publique au premier appel et `127.0.0.1` au second → la connexion utilise la première adresse ou échoue.

---

### SEC-08 — Case « MFA requise » sans effet (Moyen) [Vérifié]

**Preuve** : champ `mfaRequired` de la politique (`packages/shared/src/password.ts:16-17`, commentaire « the second factor itself is not implemented yet », devenu faux depuis ADR-0028) ; case affichée `apps/web/features/admin/settings/SettingsPage.tsx:113` ; aucune lecture côté serveur (recherche `mfaRequired` : seules occurrences = résultat de connexion `packages/db/src/auth.ts:42,171`, sans lien avec la politique).
**Scénario** : un administrateur coche la case, croit l'authentification forte imposée et le déclare à l'OIM ; aucun utilisateur n'est concerné.
**Correctif** : retirer la case et marquer le champ comme obsolète (ignoré, documenté), l'obligation passant par `MFA_REQUIRED_ROLES` ; ou faire de la case une source d'obligation par pays (décision DG).
**Propriétaires** : data-core (schéma), frontend (écran). **Test** : l'écran Paramètres n'affiche plus de case sans effet ; test qui échoue si un champ de `authPolicySchema` n'est lu par aucun module serveur (liste blanche explicite).

---

### SEC-09 — Cycle de vie des jetons partenaires (Moyen) [Vérifié ; journal Apache : Hypothèse]

**Preuve** : `expiresAt` nullable, `null` par défaut (`packages/shared/src/integrations.ts:273`) ; l'authentification ne vérifie ni le statut du créateur ni celui du projet (`apps/worker/integrations/src/feed/tokens.ts:157-167`) ; jeton accepté dans l'URL si `allowUrlKey` (`integrations.ts:263`, `apps/worker/integrations/src/feed/service.ts:68-76`) ; journal Apache au format `combined` (`deploy/apache/oim-madagascar.conf:14`), qui contient la requête avec ses paramètres.
**Contrôles existants vérifiés** : jeton aléatoire de 256 bits haché SHA-256 (`tokens.ts:17-23`), isolation par projet (`service.ts:164-169`), limite de débit par jeton (`service.ts:171-175`), journal d'accès et audit quotidien.
**Scénario** : un consultant d'un cluster quitte sa fonction ; son jeton Power BI sans échéance continue de lire les agrégats validés ; ou une URL `?key=` copiée dans un ticket et dans les journaux Apache conservés hors serveur (M5) est réutilisée.
**Correctif** : échéance obligatoire (max. 365 jours, défaut 180), alerte 14 jours avant ; révocation (ou suspension) des jetons créés par un utilisateur désactivé, auditée ; `LogFormat` Apache sans chaîne de requête pour `/api/integrations/feed/`, ou masquage de `key=`.
**Propriétaires** : data-core (schéma, désactivation d'utilisateur), devops-sre/Saturin (Apache). **Test** : création sans `expiresAt` → 422 ; désactivation du créateur → jeton `revoked` et 401.

---

### SEC-10 — Pas de quota sur les tâches d'export (Moyen) [Vérifié]

**Preuve** : `createExportJob` (`apps/worker/integrations/src/export/service.ts:401-455`) ne fait aucun appel à `hitRateLimit` ; la déduplication n'existe que pour une tâche identique en cours et `force: true` la contourne (`:420`) ; `retryExportJob` impose `force: true` (`:462-470`) ; la vérification SELECT puis INSERT n'est pas atomique (HLD §5.1).
**Scénario** : un analyste (ou un script avec une session volée) enchaîne des « Réessayer » et des envois de périodes variées : charge sur l'instance DHIS2 nationale, risque de blocage du compte de service par le ministère, et avec AUD-10 (`CREATE`/`UPDATE`) effets non idempotents.
**Correctif** : limite par utilisateur et par cible (ex. 10 tâches réelles / heure, configurable), refus 429 ; au plus une tâche réelle `queued|running|retry_wait` par cible (contrainte ou verrou applicatif, rejoint AUD-17).
**Propriétaire** : workflow-reports. **Test** : 11e tâche réelle dans l'heure → 429 `rate_limited` ; deux `retry` concurrents → une seule tâche active.

---

### SEC-11 — Données techniques personnelles jamais purgées (Moyen) [Vérifié]

**Preuve** : la purge (`packages/db/src/retention.ts`, appelée par `apps/worker/src/maintenance.ts:25-29`) traite charges brutes, journaux IA et notifications ; aucune instruction `DELETE` sur `sessions` (IP et navigateur, `packages/db/src/auth.ts:155-163`), `feed_access_log` (IP, `apps/worker/integrations/src/feed/tokens.ts:202-213`), `rate_limits`, `trusted_devices` (recherche du 14 nov. dans `apps/` et `packages/`).
**Scénario** : demande d'accès ou contrôle de conformité de l'OIM : la plateforme conserve sans limite des adresses IP de partenaires et d'utilisateurs, contrairement à la minimisation (R-NF-15, ADR-0022).
**Correctif** : ajout à la purge : sessions expirées ou révoquées depuis plus de 30 jours, appareils de confiance expirés, fenêtres de limitation de plus de 1 jour, `feed_access_log.ip` mis à `NULL` après 90 jours (durées à valider par privacy-officer / DG, EXT-10).
**Propriétaire** : data-core. **Test** : jeu synthétique daté → purge → lignes supprimées ou IP nulles, compteurs dans le résultat de `runRetentionPurge`.

---

### SEC-12 — Exclusion des champs personnels modifiable par un chef de projet (Moyen) [Vérifié]

**Preuve** : `PATCH /api/ingestion/forms/:id` accepte `normalisation` avec la seule permission `form:map` (`apps/web/app/api/(ingestion)/ingestion/forms/[id]/route.ts:20-35`, `apps/web/app/api/(ingestion)/_lib/guards.ts:25-29`) ; `form:map` appartient au `project_manager` (`packages/shared/src/permissions.ts:87`) ; la nouvelle configuration est écrite et auditée (`apps/worker/ingestion/src/admin.ts:136-157`) sans contrôle de réduction de `excludeFields`.
**Scénario** : un chef de projet retire « nom du répondant » des champs exclus pour faciliter un contrôle qualité ; les soumissions suivantes stockent la donnée personnelle (ADR-0011, ADR-0027). L'audit le montre a posteriori seulement. CLAUDE.md §8 réserve à la DG ce qui engage l'OIM sur les champs personnels.
**Correctif** : toute **réduction** de `excludeFields` exige `connector:manage` (administrateur), un motif et un événement d'audit distinct `form.pii_exclusion_reduced` ; notification aux administrateurs.
**Propriétaire** : ingestion ; décision DG / privacy-officer sur le rôle habilité. **Test** : chef de projet qui retire un champ exclu → 403 ; ajout d'un champ exclu → 200.

---

### SEC-13 — Session non renouvelée après le second facteur (Faible) [Vérifié]

**Preuve** : `verifySecondFactor` met à jour la session existante (`packages/db/src/mfa.ts:319-322`) ; le jeton émis après le mot de passe (`auth.ts:149-163`) devient un jeton pleinement authentifié. Idem `confirmEnrolment` (`mfa.ts:241`).
**Scénario** : un jeton de session « en attente » exposé (poste partagé, extension de navigateur) devient valide dès que l'utilisateur légitime saisit son code.
**Correctif** : émettre un nouveau jeton à la validation du facteur, révoquer l'ancien, renvoyer le cookie. **Propriétaire** : data-core. **Test** : l'ancien jeton est refusé après vérification ; le nouveau est accepté.

### SEC-14 — IP d'audit falsifiable sur les liens signés (Faible) [Vérifié]

`apps/web/app/api/(integrations)/integrations/report-files/[runId]/[format]/route.ts:39` prend la **première** valeur de `X-Forwarded-For`, contrôlée par le client, au lieu de `clientIp(req)` (`packages/db/src/http.ts:32-41`). Scénario : le téléchargement d'un rapport par un lien transféré est journalisé avec une IP choisie par le téléchargeur. Correctif : `clientIp(req)`. Propriétaire : workflow-reports. Test : en-tête `X-Forwarded-For: 1.2.3.4, 5.6.7.8` avec `TRUSTED_PROXY_HOPS=1` → audit `ip = 5.6.7.8`.

### SEC-15 — Site lu sans filtre de pays/projet (Faible) [Vérifié]

`sitesById` (`apps/worker/analytics/src/geo.ts:66-74`) filtre par identifiant seul ; appelé par `mapDetail` (`apps/worker/analytics/src/contract.ts:681`) depuis `GET /api/analytics/site/:id` après autorisation de l'indicateur seulement (`apps/web/app/api/(analytics)/_lib/ctx.ts:50-57`). Les valeurs restent filtrées par projet (`contract.ts:699`) ; seules les métadonnées du site (nom, code, coordonnées) fuient entre pays. Correctif : filtre `country_id` du contexte. Propriétaire : analytics. Test : site d'un autre pays → 404.

### SEC-16 — SQL brut par concaténation (Faible) [Vérifié]

`apps/worker/analytics/src/contract.ts:827` et `:1032` construisent `ARRAY['…']` avec `sql.raw` et un doublement manuel des apostrophes ; sûr tant que `standard_conforming_strings=on` (défaut PostgreSQL), mais `form_key` provient d'une configuration éditable (`indicators.form_key`). Les autres `sql.raw` vus sont des constantes ou des valeurs validées (`metrics.ts:44` grain enum `packages/shared/src/analytics.ts:13-15`, `source.ts:29-35`, `indicators.ts:154-156`, `retention.ts:228-229`). Correctif : `textArray()` paramétré (`apps/worker/analytics/src/source.ts:56-58`). Propriétaire : analytics. Test : `form_key` contenant `'` et `\` → requête correcte, aucune erreur de syntaxe.

### SEC-17 — CSRF permissif sans en-têtes de provenance (Faible) [Vérifié]

`assertSameOrigin` (`packages/db/src/http.ts:75-85`) accepte une requête mutante sans `Origin` ni `Sec-Fetch-Site`. Les navigateurs actuels envoient l'un des deux et le cookie est `SameSite=Lax` (`http.ts:55`) : risque résiduel limité aux navigateurs anciens. Correctif : en production, exiger l'un des deux en-têtes quand un cookie de session est présent. Propriétaire : data-core. Test : `POST` avec cookie et sans en-tête de provenance → 403.

### SEC-18 — Garde-fous d'environnement absents (Faible) [Vérifié]

Cookie `Secure` seulement si `APP_BASE_URL` commence par `https://` (`packages/db/src/http.ts:54`), défaut `http://localhost:3000` (`packages/shared/src/env.ts:31`) ; `ALLOW_INSECURE_OUTBOUND=true` autorise DHIS2 en HTTP avec identifiants Basic en clair (`packages/db/src/outbound.ts:44-47`, `:183`), sans refus en production ; `CSP_REPORT_ONLY=true` désactive le blocage (SEC-06). Correctif : au démarrage, en `NODE_ENV=production` hors `DEMO_MODE`, refuser `APP_BASE_URL` non HTTPS et `ALLOW_INSECURE_OUTBOUND=true`, avertir pour `CSP_REPORT_ONLY=true`. Propriétaire : data-core. Test : `getServerEnv` avec ces combinaisons → erreur nommant la variable.

### SEC-19 — Configuration des cibles visible des non-administrateurs (Faible) [Vérifié]

`GET /api/integrations/export-targets` (`apps/web/app/api/(integrations)/integrations/export-targets/route.ts:11-19`) renvoie `targetView` complet (`apps/worker/integrations/src/export/service.ts:54-73` : `config` avec URL et `username`, `secretHint`) à tout porteur d'`export:run`. Correctif : vue réduite (id, nom, type, projet, états, `liveEnabled`) pour les non-administrateurs. Propriétaire : workflow-reports. Test : analyste → aucune clé `config`, `secretHint`.

### SEC-20 — Consultation de la charge non auditée (Faible) [Vérifié]

`apps/web/app/api/(integrations)/integrations/export-jobs/[id]/payload/route.ts:23` renvoie la charge en JSON sans audit ; seul `?download=1` est audité (`:27-33`). Les données sont des agrégats validés, petits effectifs supprimés : impact faible, mais la trace « qui a vu quoi avant envoi » est incomplète. Correctif : audit `export.payload.view`. Propriétaire : workflow-reports. Test : un appel → un événement d'audit.

### SEC-21 — Message d'exception journalisé (Faible) [Vérifié]

`packages/db/src/http.ts:126` journalise `err.message` des erreurs non prévues ; certains messages PostgreSQL reprennent la valeur fautive (`invalid input syntax for type …: "…"`). Aucune pile ni détail n'est renvoyé au client (`:127`), ce qui est conforme. Correctif : journaliser `err.name`, le code SQLSTATE et un message tronqué sans guillemets. Propriétaire : data-core. Test : erreur simulée contenant une valeur → absente de la ligne journalisée.

### SEC-22 — Verrouillage de compte par un tiers (Faible) [Vérifié]

5 échecs verrouillent 15 min (`packages/shared/src/password.ts:12-13`, `packages/db/src/auth.ts:106-124`) ; la limite par compte (`auth.ts:61`) est aussi déclenchable par un tiers. Compromis classique ; à documenter dans le runbook comptes et accès (déverrouillage par l'administrateur, alerte si un compte administrateur est verrouillé). Propriétaire : data-core. Test : alerte émise au verrouillage d'un administrateur.

### SEC-23 — Caractères de contrôle dans `next` (Faible) [Hypothèse]

`safeNextPath` (`apps/web/features/shell/lib/preferences.ts:34-37`) refuse `//` et `\` mais pas une tabulation ou un saut de ligne : `/\t/exemple.org` pourrait être normalisé en `//exemple.org` par l'analyseur d'URL du navigateur (suppression des tabulations et sauts de ligne). Effet réel à confirmer avec le routeur Next.js. Correctif : refuser tout caractère `< 0x20` et `0x7f`. Propriétaire : frontend. Test unitaire : `safeNextPath("/\t/x.org") === "/"`.

---

## 3. Contrôle d'accès : échantillon de routes (session, `can()`, filtrage projet/pays, IDOR)

Toutes les routes `(integrations)` d'export et de flux partenaires sont incluses. « Pays » = filtre `country_id` de l'acteur ; « Projet » = `requireProject` (`packages/db/src/projects.ts:72-82`, qui répond 404 si le projet n'est pas lisible, puis 403 si l'action manque).

| # | Domaine | Route et méthode | Session | Permission serveur | Isolation / IDOR | Verdict |
|---|---|---|---|---|---|---|
| 1 | integrations | `GET /integrations/export-targets` (`export-targets/route.ts:11-19`) | `authed` (`_lib.ts:21-26`) | filtrage par `accessibleProjectIds(export:run)` | Pays (`service.ts:138`) ; projets | OK ; SEC-19 |
| 2 | integrations | `POST /integrations/export-targets` (`:21-25`) | oui | `connector:manage` | projet du pays de l'acteur (`service.ts:159`) | OK ; SEC-03 |
| 3 | integrations | `GET` / `PATCH /export-targets/:id` (`[id]/route.ts:11-21`) | oui | `connector:manage` | Pays (`service.ts:131-135`) | OK ; SEC-03 |
| 4 | integrations | `POST /export-targets/:id/test` (`[id]/test/route.ts:8-12`) | oui | `connector:manage` | Pays | OK (audit `export_target.test`) |
| 5 | integrations | `GET`/`PUT /export-targets/:id/mappings` | oui | `connector:manage` | Pays (`service.ts:263`, `:275`) | OK |
| 6 | integrations | `GET`/`PUT /export-targets/:id/unit-mappings` | oui | `connector:manage` | Pays (`service.ts:314`, `:324`) | OK |
| 7 | integrations | `GET /integrations/export-jobs` (`export-jobs/route.ts:11-18`) | oui | `export:run` (projet demandé) ou liste des projets | Pays + projets (`service.ts:481-486`, liste vide → `false`) | OK |
| 8 | integrations | `POST /integrations/export-jobs` (`:21-27`) | oui | `export:run` sur `body.projectId` | cible du pays (`service.ts:407`), cible d'un autre projet refusée (`:408`) | OK ; SEC-10 |
| 9 | integrations | `GET /export-jobs/:id` (`[id]/route.ts:8-18`) | oui | `export:run` sur le projet de la tâche | Pays (`service.ts:475-479`) puis projet | OK |
| 10 | integrations | `POST /export-jobs/:id/retry` | oui | idem | Pays (`service.ts:458`) | OK ; SEC-10 |
| 11 | integrations | `GET /export-jobs/:id/payload` | oui | idem | idem | OK ; SEC-20 |
| 12 | integrations | `GET /export-jobs/:id/artifact` | oui | idem, téléchargement audité | idem ; `nosniff` + `attachment` (`_lib.ts:33-43`) | OK |
| 13 | integrations | `GET`/`POST /integrations/feed-tokens` | oui | `project:update` | Pays (`tokens.ts:45-48`, `:86-93`) | OK ; SEC-09 |
| 14 | integrations | `GET`/`DELETE /feed-tokens/:id`, `GET …/accesses` | oui | `project:update` sur le projet du jeton | Pays puis projet | OK |
| 15 | integrations | `GET /integrations/feed/:project/:collection` (jeton partenaire) | jeton Bearer (`feed/service.ts:147-161`) | portée du jeton (`:185-200`) | projet du jeton imposé (`:164-169`) | OK ; SEC-09 |
| 16 | integrations | `GET /integrations/connectors` | oui | `connector:manage` | — | OK |
| 17 | integrations | `GET /integrations/datasets/:id/regional-export` | oui | décidé par `exportDatasetForRegionalReview` (@mdp/db) | idem | Non approfondi (service non relu) |
| 18 | integrations | `GET /integrations/report-files/:runId/:format` (lien signé, sans session) | HMAC temps constant (`links.ts:47-60`) | — | lien par version et format | OK ; SEC-14 |
| 19 | integrations | `POST /integrations/report-templates/validate` | oui | `report:draft`, **après** lecture du corps | projet | SEC-05 |
| 20 | core | `GET /core/audit` (`audit/route.ts:11-38`) | oui | `audit:read` (projet) ou `audit:read_all` | projet ; export CSV audité, formules neutralisées (`audit.ts:145-151`) | OK |
| 21 | core | `POST /core/comments/:id/resolve` | oui | `comment:resolve` ou auteur + `comment:write` (`comments.ts:221-226`) | lot → projet | OK |
| 22 | core | `GET /core/datasets/:id/records` | oui | `loadDatasetAccess` (`datasets.ts:580`) | lot → projet ; lignes utilisables (`:594`) | OK |
| 23 | core | `DELETE /core/memberships/:id` | oui | `project:manage_members` ou `user:manage` (`users.ts:371-382`) | 404 si projet non lisible | OK |
| 24 | core | `PATCH`/`POST …/notifications/channels/:id[/test]` | oui | `settings:manage` | — | OK ; SEC-01 |
| 25 | core | `POST /core/notifications/webhooks/twilio/:id` (sans session) | signature Twilio (`route.ts:25`) | — | canal par identifiant | SEC-05 |
| 26 | analytics | `GET /analytics/records`, `GET /analytics/export` | oui | `data:read` (`analytics/src/http.ts:37-39`) ; `export:run` pour l'export (`:111`) | projet ; indicateur du projet (`http.ts:29`) | OK |
| 27 | analytics | `GET /analytics/site/:id` | oui | `data:read` + indicateur | site sans filtre | SEC-15 |
| 28 | analytics | `POST /analytics/alerts/:id/acknowledge` | oui | `data:comment` sur le projet de l'alerte (`alerts.ts:137`) | projet | OK |
| 29 | ingestion | `GET`/`PATCH /ingestion/forms/:id` | oui | `form:map` sur projets courant et cible, administrateur pour un formulaire non affecté | Pays (`admin.ts:124`, `:130`) | OK ; SEC-12 |
| 30 | ingestion | `POST /ingestion/connector/webhook-secret` | oui | `connector:manage` | — ; secret rendu une fois, haché | OK |
| 31 | ingestion | `POST /ingestion/webhook` (KoBo, sans session) | secret partagé haché, temps constant (`connector.ts:262-268`, `crypto.ts:27-31`) | — | pays par défaut | OK (limite de débit `webhook.ts:71-79`, corps ≤ 2 Mio `:85`) |

Aucune IDOR n'a été trouvée sur les routes d'export : chaque accès par identifiant filtre d'abord le pays de l'acteur puis vérifie `export:run` sur le projet de la ressource. Point d'attention : `accessibleProjectIds` (`packages/shared/src/permissions.ts:162-170`) ignore la restriction de pays des rôles liés au pays que `can()` applique (`:139`) ; aujourd'hui compensé par le filtre `country_id` des requêtes (`service.ts:482`), à préserver dans toute nouvelle requête de liste.

---

## 4. Domaines audités sans écart significatif (vérifiés)

| Domaine | Constat | Preuve |
|---|---|---|
| Authentification | argon2, réponse générique, coût constant pour un compte inconnu, limite par compte et par IP partagée en base | `auth.ts:49-79`, `ratelimit.ts:15-36` |
| Sessions | jetons opaques hachés, expiration d'inactivité et absolue, révocation à la déconnexion, au changement de mot de passe, à la désactivation, à la réinitialisation MFA | `auth.ts:193-231`, `:254-257`, `users.ts:243`, `:310`, `mfa.ts:432` |
| Cookies | `HttpOnly`, `SameSite=Lax`, `Secure` en HTTPS ; cookie d'appareil limité à `/api/core/auth` | `packages/db/src/http.ts:53-72` |
| MFA | TOTP chiffré, anti-rejeu par pas, codes de secours HMAC à usage unique (mise à jour conditionnelle), limite de débit | `mfa.ts:99-109`, `:272`, `:297-311` |
| Gestion d'erreurs | réponse 500 générique, `requestId` | `http.ts:113-131` |
| SSRF KoBo / DHIS2 / IA | HTTPS, adresses privées et métadonnées refusées (IPv4/IPv6, formes mappées), identifiants dans l'URL refusés, redirections refusées | `outbound.ts:74-160`, `:174-256`, `dhis2.ts:51`, `:138`, `:166`, `kobo.ts:151`, `ai/transport.ts:59` |
| TLS vers DHIS2 | aucune occurrence de `rejectUnauthorized`, `NODE_TLS_REJECT_UNAUTHORIZED` ou `NODE_EXTRA_CA_CERTS` dans `apps/`, `packages/`, `deploy/` | recherche du 14 nov. ; valeur de `deploy/.env` du serveur : non vérifiable |
| Secrets DHIS2 | chiffrés, jamais renvoyés, liés à l'origine, absents des erreurs (`err.name` seul) | `service.ts:54-73`, `:216-226`, `dhis2.ts:149`, `:170` |
| Audit | écriture seule (déclencheurs), clés sensibles retirées | `audit.ts:29-45` ; `0001_core_identity.up.sql` (inventaire §1.2) |
| Téléversements | modèles 10 Mio lus avec plafond, archives ZIP bornées (entrées, taille décompressée, ZIP64 et chiffrement refusés), XLSForm borné | `report-templates/route.ts:31`, `zip-limits.ts:32-95`, `forms/import-xlsform/route.ts:19` |
| Injection CSV | neutralisation des formules dans le flux et l'export d'audit | `feed/odata.ts:390`, `audit.ts:149` |
| OData | filtre analysé en mémoire (pas de SQL), longueur bornée | `feed/odata.ts:243-246` |
| Liens signés | HMAC à clé dérivée propre, comparaison en temps constant, expiration | `reports/links.ts:15-60` |
| XSS | aucun `dangerouslySetInnerHTML`, CSP à nonce | recherche du 14 nov. ; `csp.ts:36` |

---

## 5. Limites de cet audit

- Aucun test exécuté, aucune analyse dynamique (ZAP), aucune analyse statique outillée : seule la CI d'une PR fera foi pour les tests proposés.
- Services non relus en détail : `exportDatasetForRegionalReview`, services de rapports et d'IA (hors permissions de route), `features/admin/export`, routes `users/*` (seules les révocations de sessions ont été vérifiées).
- Configuration réelle du serveur (`deploy/.env`, vhost TLS créé par certbot, `LimitRequestBody`, format des journaux, pare-feu) : non vérifiable sans Saturin (inventaire §4).
- Bibliothèques tierces (comportement d'undici sur les redirections inter-origines, rendu HTML des infobulles ECharts) : hypothèses à confirmer par les tests proposés.
