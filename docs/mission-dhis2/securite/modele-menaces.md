# MDP — Modèle de menaces STRIDE : flux KoBo → MDP → DHIS2 et flux partenaires

- **Auteur :** agent `security-engineer`. **Date :** 14 novembre 2026. **Base :** branche `feature/mdh-passe-1` (lecture du code, aucun test exécuté).
- **Périmètre :** collecte DTM/FMP (KoBoToolbox), traitement et validation dans MDP, export agrégé vers DHIS2 (laboratoire puis instance nationale, EXT-05), flux de données validées vers les partenaires (OData/CSV, Power BI), passerelle de notifications et fournisseur d'IA en tant que sorties réseau, chaîne de livraison.
- **Hors périmètre :** flux DHIS2 → MDP (EXT-02, inexistant) ; données individuelles vers DHIS2 (EXT-03, aucun flux par défaut). Toute ouverture exigerait de reprendre ce modèle.
- **Références :** constats `SEC-xx` (`audit-applicatif.md`), `AUD-xx` (`../dhis2/audit-connecteur.md`), écarts d'exploitation `C/M/m` (`../infra/inventaire-outils.md`), architecture (`../architecture/hld.md`). Les décisions institutionnelles (EXT-xx) ne sont pas supposées.

## 1. Actifs à protéger

| Actif | Où | Sensibilité |
|---|---|---|
| Soumissions brutes KoBo (peuvent contenir des données personnelles avant exclusion) | `ingestion_inbox`, `submissions.payload` | Élevée (R-NF-15) |
| Agrégats validés/publiés et charges d'export | agrégats analytics, `export_jobs.payload` | Moyenne (petits effectifs supprimés) ; **intégrité** critique une fois dans DHIS2 national |
| Identifiants DHIS2 (PAT ou mot de passe du compte de service) | `export_targets.secret_encrypted` | Critique (écriture dans le système national) |
| Jeton API KoBo, secret du webhook | `kobo_connectors` | Élevée |
| Jetons partenaires du flux | `feed_tokens` (haché) | Élevée (lecture des agrégats du projet) |
| `SECRET_KEY`, `DATABASE_URL`, clé SSH de déploiement | `deploy/.env`, secrets GitHub | Critique (racine de confiance) |
| Sessions, secrets TOTP, codes de secours | `sessions`, `user_mfa`, `mfa_recovery_codes` | Élevée |
| Journal d'audit | `audit_events` | Élevée (preuve, non-répudiation) |
| Registre d'export | `export_ledger` | Élevée (décide ce qui est envoyé ou supprimé, AUD-03) |

## 2. Acteurs de menace retenus

| Acteur | Capacité supposée |
|---|---|
| Internet anonyme | Requêtes HTTPS vers l'instance, sans compte |
| Enquêteur ou répondant malveillant | Saisie libre dans un formulaire KoBo |
| Détenteur d'un secret fuité (webhook, jeton partenaire, PAT) | Usage direct du secret |
| Utilisateur interne avec rôle (analyste, chef de projet) | Actions de son rôle, curiosité ou erreur |
| Administrateur compromis (hameçonnage, pas de MFA imposé) | Toute la console d'administration |
| Opérateur du serveur partagé / autre application du VPS | Réseau local de l'hôte, éventuellement Docker |
| Chaîne d'approvisionnement (dépendance, action CI, image) | Code exécuté en CI ou en production |

## 3. Diagramme de flux et frontières de confiance

```mermaid
flowchart LR
  subgraph Z0["Internet (non fiable)"]
    U[Navigateur utilisateur]
    P[Partenaire Power BI / Excel]
    A[Attaquant anonyme]
  end
  subgraph Z1["Tiers de confiance partielle"]
    K[KoBoToolbox OIM]
    D[(DHIS2 laboratoire / national)]
    N[Fournisseurs de notification<br/>Twilio, Meta, Teams, webhook]
    I[Fournisseur d'IA]
  end
  subgraph Z2["Hôte partagé (VPS)"]
    AP[Apache TLS<br/>frontière TB1]
    subgraph Z3["Docker : MDP"]
      W[web Next.js<br/>session, can, CSRF, CSP]
      WK[worker<br/>ingestion, analytics,<br/>integrations, core]
      DB[(PostgreSQL<br/>rôle propriétaire M4)]
    end
    OA[Autres applications<br/>du VPS : inconnues C3]
  end
  subgraph Z4["Chaîne de livraison"]
    GH[GitHub main non protégée C1<br/>CI, GHCR]
  end

  U -- "TB1 HTTPS + cookie de session" --> AP
  P -- "TB1 HTTPS + Bearer mdpf_ / ?key=" --> AP
  A -- TB1 --> AP
  K -- "TB2 webhook + secret partagé" --> AP
  AP -- "TB3 boucle locale, X-Forwarded-For" --> W
  W -- "TB4 SQL" --> DB
  WK -- TB4 --> DB
  WK -- "TB5 API KoBo + jeton (garde SSRF)" --> K
  WK -- "TB6 HTTPS + PAT/Basic (garde SSRF, sans redirection)" --> D
  W -- "TB6 test de connexion" --> D
  WK -- "TB7 HTTPS sans garde SSRF (SEC-01)" --> N
  WK -- "TB7 HTTPS + clé (garde SSRF)" --> I
  WK -. "atteignable via SEC-01 / SEC-07" .-> OA
  GH -- "TB8 SSH + images GHCR, déploiement automatique" --> Z3
```

| Frontière | Entre | Contrôle d'entrée principal | Faiblesse principale |
|---|---|---|---|
| TB1 | Internet ↔ Apache | TLS Let's Encrypt, HSTS (inventaire §1.6) | pas de `LimitRequestBody` global dans le dépôt (SEC-05), pas de pare-feu applicatif |
| TB2 | KoBo → webhook MDP | secret partagé haché, limite de débit par IP, 2 Mio | secret unique par pays, pas de rotation à recouvrement |
| TB3 | Apache → `web` | écoute sur 127.0.0.1, `TRUSTED_PROXY_HOPS=1` | une route lit encore la première valeur de `X-Forwarded-For` (SEC-14) |
| TB4 | Applications → base | requêtes paramétrées, audit en écriture seule | rôle propriétaire (M4) : déclencheurs d'audit désactivables |
| TB5 | `worker` → KoBo | garde SSRF, jeton chiffré | rebinding DNS (SEC-07) |
| TB6 | `worker`/`web` → DHIS2 | HTTPS vérifié, redirections refusées, secret lié à l'origine | gouvernance d'activation (SEC-03), MFA non imposé (SEC-02), clé non rotative (SEC-04) |
| TB7 | `worker` → tiers (notifications, IA) | garde SSRF pour l'IA seulement | passerelle de notifications non gardée (SEC-01) ; pas de filtrage réseau des sorties (m8) |
| TB8 | GitHub → production | CI (lint, tests, Trivy, licences), clé SSH dédiée | `main` non protégée (C1), pas de secret scanning (M7), actions non épinglées (m2) |

## 4. Flux 1 — KoBo → MDP (collecte)

| STRIDE | Menace | Contrôles existants (vérifiés) | Manques |
|---|---|---|---|
| **S**poofing | Fausses soumissions postées au webhook par un détenteur du secret | Secret haché comparé en temps constant (`ingestion/src/connector.ts:262-268`) ; limite de débit et limite des mauvais secrets par IP (`webhook.ts:71-79`) | Secret unique par pays, sans rotation à recouvrement ; pas de contrôle croisé systématique avec l'API KoBo [Hypothèse : la réconciliation planifiée ne compare que les identifiants] ; validation humaine en 3 niveaux comme filet (ADR-0025) |
| **T**ampering | Valeurs piégées (HTML, très longues chaînes) dans les réponses | Normalisation, quarantaine géographique, plafond de 2 Mio | Valeur rendue sans échappement dans une infobulle (SEC-06) |
| **R**epudiation | Contestation de l'origine d'une soumission | `_uuid` KoBo, horodatage de réception, journal des exécutions | Pas de journal de l'IP émettrice du webhook dans l'inbox [Hypothèse] |
| **I**nformation disclosure | Données personnelles stockées malgré l'exclusion | Exclusion avant stockage (`webhook.ts:106-109`, ADR-0011/0027), priorité de traitement des lignes non protégées | Exclusions réductibles par un chef de projet (SEC-12) ; purge des métadonnées techniques absente (SEC-11) |
| **D**enial of service | Saturation du webhook ou de `web` | Limite par IP, 2 Mio côté application et Apache (constat Saturin), réponse 503 + rattrapage | Corps non bornés sur les autres routes (SEC-05) |
| **E**levation of privilege | Jeton KoBo volé utilisé contre le compte KoBo de l'OIM | Jeton chiffré, jamais renvoyé (4 derniers caractères) | Clé non rotative (SEC-04) ; droits du jeton côté KoBo à limiter (lecture seule) [Hypothèse : non documenté] |

## 5. Flux 2 — MDP → DHIS2 (export agrégé)

| STRIDE | Menace | Contrôles existants (vérifiés) | Manques |
|---|---|---|---|
| **S**poofing | Envoi vers un faux DHIS2 (URL changée, DNS détourné) | HTTPS avec vérification TLS (aucune désactivation dans le code), secret lié à l'origine (`export/service.ts:216-226`) | Un seul administrateur peut changer URL **et** secret (SEC-03) ; MFA non imposé (SEC-02) |
| **S**poofing | Usurpation du compte de service DHIS2 avec un PAT volé | Secret chiffré, jamais renvoyé ni journalisé (`dhis2.ts:149`, `:170`) | PAT sans échéance obligatoire ni rappel ; `SECRET_KEY` non rotative (SEC-04) ; compte dédié aux droits minimaux à exiger (EXT-05, `audit-connecteur.md` §1) |
| **T**ampering | Écriture ou **suppression** de valeurs nationales non voulues | Seuls les lots validés/publiés partent ; petits effectifs supprimés ; `liveEnabled` faux par défaut et revérifié à l'exécution ; lecture stricte du résumé d'import | `retractRemoved` vrai par défaut (AUD-01) ; registre non lié à l'instance (AUD-03) ; collisions inter-projets (AUD-04) ; période mal alignée (AUD-02) ; activation sans second regard (SEC-03) |
| **T**ampering | Re-essais non idempotents | Reprise 5 tentatives, `CREATE_AND_UPDATE` par défaut | `CREATE`/`UPDATE` autorisés (AUD-10) ; pas de quota, « Réessayer » force (SEC-10) |
| **R**epudiation | « Qui a envoyé quoi, sur quelle décision ? » | Audit transactionnel des demandes et clôtures, empreinte SHA-256 de la charge (HLD §5.5) | Sous-ensemble réellement transmis et charge de rétractation non hachés (HLD §5.5) ; aucune référence de décision EXT-08/EXT-09 (SEC-03) ; consultation de la charge non auditée (SEC-20) |
| **I**nformation disclosure | Fuite des identifiants par redirection, journaux ou erreurs | `redirect: "manual"` et 3xx en échec (`dhis2.ts:138-143`, `:166-175`), erreurs réduites à `err.name` | Configuration de cible exposée aux analystes (SEC-19) ; sauvegardes en clair (C2) |
| **I**nformation disclosure | Contenu des réponses DHIS2 dans l'interface | Conflits stockés tels quels sur la tâche | Pas de classement ni de filtrage des messages (AUD, §10) ; impact faible |
| **D**enial of service | Saturation de l'instance nationale ou blocage du compte de service | Délai par requête (≤ 300 s), attente exponentielle | Pas de découpage (AUD-10), pas de quota (SEC-10), pas de sérialisation par cible (AUD-17) |
| **E**levation of privilege | Utilisation de la sortie DHIS2 pour atteindre le réseau interne | Garde SSRF (adresses privées, DNS, redirections) | Rebinding DNS (SEC-07) ; pas de filtrage réseau des sorties du `worker` (m8) |

## 6. Flux 3 — MDP → partenaires (OData / CSV, Power BI)

| STRIDE | Menace | Contrôles existants (vérifiés) | Manques |
|---|---|---|---|
| **S**poofing | Jeton partenaire volé ou deviné | 256 bits aléatoires, stocké haché (`feed/tokens.ts:17-23`) ; révocation immédiate | Sans échéance par défaut, non lié au cycle de vie du créateur (SEC-09) |
| **T**ampering | Modification de données par le flux | Flux en lecture seule (405 sinon, `feed/service.ts:145`) | — |
| **R**epudiation | Lecture contestée | Journal d'accès par requête + audit quotidien par jeton | IP conservée sans limite (SEC-11) |
| **I**nformation disclosure | Lecture d'un autre projet ou de niveaux non autorisés | Projet du jeton imposé (`feed/service.ts:164-169`), collections et niveaux de la portée, petits effectifs masqués, agrégats validés uniquement (ADR-0029) | `?key=` dans l'URL écrit dans les journaux Apache et l'historique des postes (SEC-09) |
| **D**enial of service | Extraction massive | Limite de débit par jeton, pagination, cache court | Pas de limite par IP pour les jetons invalides (chaque essai fait une requête en base) — faible |
| **E**levation of privilege | Jeton à portée large créé par un compte compromis | Création réservée à `project:update`, auditée | MFA non imposé aux chefs de projet (SEC-02) |

## 7. Flux transverses

### 7.1 Console d'administration et sessions (utilisateurs internes)

| STRIDE | Menace | Contrôles existants | Manques |
|---|---|---|---|
| S | Vol de mot de passe | argon2, verrouillage, limite par compte et IP | MFA non imposé (SEC-02) ; case « MFA requise » trompeuse (SEC-08) |
| S | Fixation / vol de session | Jeton serveur haché, `HttpOnly`, `SameSite=Lax`, nouveau jeton à la connexion | Pas de renouvellement au second facteur (SEC-13) ; `Secure` dépendant d'une variable (SEC-18) |
| T | CSRF | `SameSite=Lax` + contrôle `Origin`/`Sec-Fetch-Site` (`packages/db/src/http.ts:75-85`) | Requêtes sans en-tête de provenance acceptées (SEC-17) |
| T | XSS | CSP à nonce, aucun HTML brut React | Infobulle ECharts (SEC-06) |
| R | Actions sensibles non tracées | `recordAudit` transactionnel, journal en écriture seule | Rôle propriétaire (M4), export d'audit hors base non persistant (M5) |
| I | IDOR entre projets | `requireProject` et filtre de pays systématiques (31 routes vérifiées) | Métadonnées de site (SEC-15) |
| D | Saturation de `web` | — | SEC-05 |
| E | Escalade par configuration | permissions serveur `can()` | Exclusions de données personnelles (SEC-12), activation de l'envoi national (SEC-03) |

### 7.2 Sorties vers les tiers (notifications, IA)

| STRIDE | Menace | Contrôles existants | Manques |
|---|---|---|---|
| I / E | SSRF vers le réseau de l'hôte partagé, métadonnées du fournisseur | Garde SSRF pour l'IA ; HTTPS exigé pour les canaux | Passerelle de notifications non gardée, redirections suivies (SEC-01) |
| I | Données envoyées au fournisseur d'IA | Charge prévisualisable, journal de charge, petits effectifs exclus (ADR-0018) | Durée de conservation des journaux IA à valider (EXT-10) |

### 7.3 Chaîne de livraison

| STRIDE | Menace | Contrôles existants | Manques |
|---|---|---|---|
| T | Code malveillant poussé sur `main` (déployé automatiquement) | CI obligatoire avant déploiement, `pnpm audit`, Trivy CRITICAL | `main` non protégée, pas de revue obligatoire (C1) ; actions non épinglées (m2) |
| I | Secret commis dans le dépôt | `.gitignore`, gitleaks ponctuel (4 faux positifs) | Pas de secret scanning en CI (M7) |
| E | Clé de déploiement réutilisée | `StrictHostKeyChecking=yes` | Nature et détenteurs de la clé non prouvés (inventaire §1.10) |

## 8. Scénarios d'abus prioritaires (chaînes de constats)

1. **Prise de contrôle de l'envoi national** : hameçonnage d'un administrateur (SEC-02) → URL + PAT d'un DHIS2 contrôlé ou national changés et `liveEnabled` coché (SEC-03) → analyste lance l'envoi → valeurs écrites, puis supprimées au prochain export complet (AUD-01, AUD-03). **Bloquant avant tout identifiant national.**
2. **Pivot réseau sur l'hôte partagé** : administrateur compromis → canal de notification pointant vers une redirection 307 interne (SEC-01) → requêtes POST arbitraires vers les autres applications du VPS ou le `worker`.
3. **Compromission durable de la racine de confiance** : fuite de `deploy/.env` (M9) + sauvegarde en clair (C2) → identifiants DHIS2/KoBo déchiffrables ; impossible de faire tourner la clé sans casser le MFA de tous (SEC-04).
4. **Exfiltration lente par un partenaire sorti du projet** : jeton sans échéance (SEC-09), journal d'accès consulté par personne.
5. **Indisponibilité le jour d'une collecte** : corps géants sur `/api/core/auth/login` (SEC-05) → redémarrages de `web` ; KoBo réessaie et le rattrapage compense, mais la validation est bloquée.

## 9. Contrôles exigés avant le premier échange interinstitutionnel

| N° | Exigence | Constats couverts | Vérification |
|---|---|---|---|
| G1 | MFA imposé aux administrateurs et chefs de projet | SEC-02, SEC-08 | Réglage serveur constaté par Saturin + test d'accès refusé |
| G2 | Envoi réel à deux personnes, ré-authentification, référence de décision ; `retractRemoved=false` par défaut | SEC-03, AUD-01 | Tests d'intégration du lot correspondant |
| G3 | Toutes les sorties réseau par la garde SSRF, adresse épinglée | SEC-01, SEC-07 | Tests unitaires + revue des appels `fetch` (aucun `globalThis.fetch` hors garde) |
| G4 | Trousseau de clés versionné et runbook de rotation exercé en laboratoire | SEC-04 | Exercice consigné dans ClickUp |
| G5 | Corps bornés et limite Apache | SEC-05 | Test `chunked` + constat Saturin |
| G6 | `main` protégée, secret scanning en CI | C1, M7 | API GitHub + job CI |
| G7 | Sauvegardes chiffrées hors serveur | C2 | Constat Saturin |
| G8 | Compte de service DHIS2 dédié, droits minimaux, PAT à échéance ≤ 90 jours | EXT-05 | Décision ministère + préflight en ligne (`../dhis2/preflight.md`) |
