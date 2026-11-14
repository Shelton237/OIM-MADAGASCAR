# MDP — Inventaire technique avant installation (outils, infrastructure, sécurité, journaux, supervision, sauvegardes)

- **Statut** : constat, aucune installation ni action serveur réalisée. Proposition à relire par Saturin (exploitation) et le security-engineer ; arbitrages par la DG.
- **Date** : 14 novembre 2026. **Base** : branche `feature/mdh-passe-1` (commit `b1cf1b0`), `main` = `53b7e21`.
- **Sources de preuve** : fichiers du dépôt (chemin:ligne) et faits serveur constatés par Saturin (commentaires ClickUp du 7 nov. 2026, tâche « plan d'exploitation » `123tp5xfj2b`), contrôle API GitHub du 14 nov. 2026, exécution locale de gitleaks 8.21.2 le 14 nov. 2026.
- **Règle de classement** : un script ou une configuration présents dans le dépôt ne sont jamais « installés » sans preuve serveur. Le code applicatif de `main` est déployé automatiquement (ADR-0017) ; il n'est classé « Installé et vérifié » que lorsque son comportement en production a été constaté.

Légende (classement exact) :

| Classement | Sens |
|---|---|
| **Installé et vérifié** | En service, avec une preuve datée (constat Saturin, API GitHub, fichier de workflow en vigueur, exécution réelle). |
| **Présent mais non configuré** | Le code, le script ou le réglage existe, mais il n'est pas activé ou pas terminé (preuve de l'inactivité ou de l'inachèvement). |
| **Absent** | Rien dans le dépôt ni dans les constats ne le met en place. |
| **Non vérifiable sans Saturin** | Dépend de l'état du serveur ou de réglages d'administration (serveur, GitHub) qu'aucune preuve ne couvre. |

---

## 1. Inventaire par domaine

### 1.1 Services et conteneurs

| Élément | Preuve | Classement |
|---|---|---|
| Conteneur `web` (Next.js, port hôte `127.0.0.1:3210`) | `deploy/docker-compose.prod.yml:170-187` ; Saturin 7 nov. : healthy | Installé et vérifié |
| Conteneur `worker` (pg-boss, sonde `/health` port interne 3001) | `deploy/docker-compose.prod.yml:189-213` ; Saturin 7 nov. : healthy | Installé et vérifié |
| Conteneur `db` PostgreSQL 16 + PostGIS | `deploy/docker-compose.prod.yml:56-105` ; Saturin 7 nov. : healthy | Installé et vérifié |
| Conteneur `pgbouncer` (image épinglée par digest sur le serveur) | `deploy/docker-compose.prod.yml:109-128` ; Saturin 7 nov. | Installé et vérifié |
| Tâche `migrate` (expand/contract, `lock_timeout` 5 s) | `deploy/docker-compose.prod.yml:130-145` ; Saturin 7 nov. : migrations 0080–0087 appliquées | Installé et vérifié |
| Service `gotenberg` (PDF, profil `pdf`) | `deploy/docker-compose.prod.yml:219-234` ; Saturin 7 nov. : profil non activé. **Écart documentaire** : `docs/decisions/0020-…md:3` indique « convertisseur PDF activé en production » | Présent mais non configuré |
| Service `bootstrap-admin` (profil `bootstrap`, usage initial) | `deploy/docker-compose.prod.yml:147-165` | Non vérifiable sans Saturin |
| Apache de l'hôte en frontal, vhost MDP | `deploy/apache/oim-madagascar.conf` ; Saturin 7 nov. | Installé et vérifié |
| Autres applications du VPS partagé (nombre, ports, consommation) | Saturin 7 nov. : « VPS partagé » ; inventaire 0.0 demandé le 6 nov., non livré | Non vérifiable sans Saturin |
| Laboratoire DHIS2 isolé (MDH-03) | `docs/mission-dhis2/BOARD.md` : « À faire » | Absent |

### 1.2 Base de données

| Élément | Preuve | Classement |
|---|---|---|
| Réglages mémoire (`DB_MEM_LIMIT` 512m par défaut, `shared_buffers`, `work_mem`…) : valeurs effectives | `deploy/docker-compose.prod.yml:64-79` ; valeurs réelles dans `deploy/.env` du serveur ; prises en compte seulement à la recréation de `db` | Non vérifiable sans Saturin |
| `statement_timeout` 60 s, `idle_in_transaction_session_timeout` 5 min, requêtes lentes > 1 s sans paramètres (`log_parameter_max_length=0`) | `deploy/docker-compose.prod.yml:80-89` ; date de création du conteneur `db` inconnue | Non vérifiable sans Saturin |
| `pg_stat_statements` | Migration 0086 appliquée ; Saturin 7 nov. : préchargement effectif seulement à la recréation de `db`, non faite | Présent mais non configuré |
| Journal d'audit non modifiable (déclencheurs `UPDATE/DELETE/TRUNCATE` refusés) | `packages/db/migrations/0001_core_identity.up.sql` ; migrations appliquées jusqu'à 0087 (Saturin 7 nov.) | Installé et vérifié |
| Rôle applicatif non propriétaire `mdp_app` (sans `UPDATE/DELETE` sur `audit_events`) | `docs/runbooks/suppression-et-droit-acces.md` §4 ; or `web` et `worker` se connectent avec `POSTGRES_USER` (propriétaire) : `deploy/docker-compose.prod.yml:180, 198` | Absent |
| Export quotidien du journal d'audit hors base (`AUDIT_EXPORT_DIR`) | `docs/runbooks/suppression-et-droit-acces.md` §5 ; aucun volume monté pour ce répertoire dans `deploy/docker-compose.prod.yml` (un export activé tel quel serait perdu à la recréation du conteneur) | Non vérifiable sans Saturin |
| Chiffrement au repos (disque du VPS, volume `pgdata`) | Aucune mention | Non vérifiable sans Saturin |
| PgBouncer en `scram-sha-256`, mode transaction | `deploy/docker-compose.prod.yml:118-122` | Non vérifiable sans Saturin |

### 1.3 Docker et ressources

| Élément | Preuve | Classement |
|---|---|---|
| Disque `/` 142 Go, 67 % après purge (99 % le 7 nov.) | Saturin 7 nov. | Installé et vérifié |
| RAM, CPU, swap de l'hôte | Inventaire 0.0 non livré | Non vérifiable sans Saturin |
| Purge automatique des images et du cache de build par `deploy.sh` | `deploy/scripts/deploy.sh` (aucune commande `prune`) ; carte ouverte par Saturin le 7 nov. | Absent |
| Limites mémoire `db` 512m, `web` 512m, `worker` 256m (valeurs effectives) | `deploy/docker-compose.prod.yml:64, 177, 194` ; surcharge possible dans `deploy/.env` | Non vérifiable sans Saturin |
| Limite mémoire `pgbouncer` | Aucune clé `mem_limit` sur ce service | Absent |
| Réseau `backend` interne (`internal: true`), `web` publié sur la boucle locale seulement | `deploy/docker-compose.prod.yml:176, 236-239` | Non vérifiable sans Saturin |
| Images `web`/`worker` exécutées en utilisateur non root (uid 10001) | `deploy/docker/web.Dockerfile:34-37`, `worker.Dockerfile:29-32` ; image `tools` en `USER root` (`web.Dockerfile:46`) | Non vérifiable sans Saturin |
| Durcissement des conteneurs (`no-new-privileges`, `cap_drop`, `read_only`, `pids_limit`) | Aucune de ces clés dans `deploy/docker-compose.prod.yml` | Absent |
| Configuration du démon Docker (`/etc/docker/daemon.json`, userns, `live-restore`), versions Docker et Compose | Aucune preuve | Non vérifiable sans Saturin |

### 1.4 Supervision et alertes

| Élément | Preuve | Classement |
|---|---|---|
| UptimeRobot : `/api/health` (mot-clé `"status":"ok"`) et `/login`, toutes les 5 min | `deploy/scripts/monitoring-setup.mjs` ; Saturin 7 nov. | Installé et vérifié |
| healthchecks.io : `mdp-backup` (1 j, grâce 2 h) et `mdp-worker` (5 min, grâce 10 min) | `deploy/scripts/monitoring-setup.mjs`, `apps/worker/src/heartbeat.ts` ; Saturin 7 nov. | Installé et vérifié |
| Contacts d'alerte (Fabrice) et test des contacts | `docs/runbooks/supervision.md` §0 étape 5 ; Saturin 7 nov. : « restent à faire » | Présent mais non configuré |
| Rotation des deux clés d'API (UptimeRobot, healthchecks.io) passées en clair | Saturin 7 nov. : « restent » | Absent |
| Alerte d'expiration TLS à 14 jours | `docs/runbooks/supervision.md` §0 : dépend du plan UptimeRobot | Non vérifiable sans Saturin |
| Sondes Docker `HEALTHCHECK` (`web`, `worker`, `db`, `pgbouncer`) | Dockerfiles et compose ; Saturin 7 nov. : healthy | Installé et vérifié |
| Alertes e-mail de la plateforme (notifications, seuils, MFA réinitialisée, diffusion de rapports) | `SMTP_HOST` vide (Saturin 7 nov.) | Présent mais non configuré |
| Prometheus, Alertmanager, node-exporter, postgres-exporter (ADR-0015) | `docs/decisions/0015-supervision-prometheus.md:3` : « proposé » | Absent |
| Point de métriques `/api/metrics` | Aucune occurrence dans `apps/` (recherche du 14 nov.) | Absent |
| Métriques d'export DHIS2 (âge de la dernière synchro, envois, échecs, files, durées) | Seulement des compteurs pg-boss dans `/health/details` et la ligne du signal de vie (`pending_jobs`, `failed_jobs`) : `docs/runbooks/supervision.md` §2, §2 bis | Absent |

### 1.5 Journaux

| Élément | Preuve | Classement |
|---|---|---|
| Rotation `json-file` 10 Mo × 5 sur `web`, `worker`, `pgbouncer` | `deploy/docker-compose.prod.yml:6-11` ; Saturin 7 nov. | Installé et vérifié |
| Rotation sur `db` | Saturin 7 nov. : à sa prochaine recréation | Présent mais non configuré |
| Rotation sur `gotenberg` | Pas d'ancre `logging` sur ce service (`deploy/docker-compose.prod.yml:219-234`) | Absent |
| Journaux applicatifs JSON sur la sortie standard (`LOG_LEVEL`) | `apps/worker/src/index.ts:24` | Non vérifiable sans Saturin |
| Centralisation des journaux | Saturin 7 nov. : aucune | Absent |
| Conservation hors serveur des journaux (Apache, conteneurs, audit) | Aucune preuve ; rétention locale d'environ 50 Mo par service | Absent |
| Journaux Apache MDP et leur `logrotate` | `deploy/apache/oim-madagascar.conf:13-14` | Non vérifiable sans Saturin |
| `logrotate` de `/var/log/mdp-backup.log` | `docs/runbooks/reprise-apres-sinistre.md` §2 (demandé) | Non vérifiable sans Saturin |
| Taille et persistance de `journald` | Aucune preuve | Non vérifiable sans Saturin |
| Violations CSP journalisées (`"msg":"csp_violation"`), limitées par client | `apps/web/app/api/(core)/core/csp-report/route.ts:27` ; `docs/runbooks/supervision.md` §5 | Non vérifiable sans Saturin |

### 1.6 Sécurité réseau et système

| Élément | Preuve | Classement |
|---|---|---|
| TLS Let's Encrypt (certbot) | Saturin 7 nov. | Installé et vérifié |
| Renouvellement automatique du certificat (timer certbot) | Aucune preuve | Non vérifiable sans Saturin |
| HSTS `max-age=31536000` | `deploy/apache/security-headers.conf` ; Saturin 7 nov. | Installé et vérifié |
| Redirection http → https 301 | Saturin 7 nov. | Installé et vérifié |
| Limite 2 Mio sur `/api/ingestion/webhook` (Apache, 413 constaté) et 2 Mio côté application | Saturin 7 nov. ; `apps/worker/ingestion/src/webhook.ts:23` | Installé et vérifié |
| `ServerTokens Prod`, `ServerSignature Off`, `TraceEnable Off` | `deploy/apache/security-headers.conf` (consigne en commentaire) | Non vérifiable sans Saturin |
| Horloge NTP synchronisée | Saturin 7 nov. | Installé et vérifié |
| Pare-feu (ufw, iptables, nftables) et règles Docker | Inventaire 0.0 non livré | Non vérifiable sans Saturin |
| SSH : `PasswordAuthentication`, `PermitRootLogin`, port, utilisateurs autorisés | Inventaire 0.0 non livré | Non vérifiable sans Saturin |
| fail2ban | Aucune preuve | Non vérifiable sans Saturin |
| unattended-upgrades (correctifs de sécurité automatiques) | Aucune preuve | Non vérifiable sans Saturin |
| Membres du groupe `docker` (équivalent root) ; compte de déploiement dédié | `docs/ops/production-deployment.md:36` (recommandé) | Non vérifiable sans Saturin |
| Ports en écoute | Aucune preuve | Non vérifiable sans Saturin |
| Filtrage des sorties réseau du `worker` (réseau `frontend` non restreint) | `deploy/docker-compose.prod.yml:212` ; seule la garde applicative existe | Absent |
| Pare-feu applicatif (ModSecurity ou équivalent) | Rien dans `deploy/apache/` | Non vérifiable sans Saturin |

### 1.7 Sécurité applicative

Code présent sur `main` (vérifié le 14 nov. par `git cat-file`), déployé par la livraison continue, testé en CI. Sauf mention, son comportement en production n'a pas été constaté.

| Élément | Preuve | Classement |
|---|---|---|
| CSP appliquée avec nonce et `strict-dynamic` | `apps/web/proxy.ts`, ADR-0026 ; Saturin 7 nov. | Installé et vérifié |
| Sessions serveur, mots de passe argon2, expiration d'inactivité et absolue | `packages/db/src/auth.ts:150-207`, ADR-0006 | Non vérifiable sans Saturin |
| Second facteur TOTP | `packages/db/src/mfa.ts`, ADR-0028 ; `MFA_REQUIRED_ROLES` vide (décision DG du 7 nov., Saturin 7 nov.) | Présent mais non configuré |
| Contrôle `can()` côté serveur sur chaque route | `packages/shared/src/permissions.ts:131`, `packages/db/src/http.ts:205` ; ex. `apps/web/app/api/(integrations)/integrations/export-targets/route.ts` | Non vérifiable sans Saturin |
| `recordAudit` dans la transaction des écritures sensibles | `packages/db/src/audit.ts:47` | Non vérifiable sans Saturin |
| Limitation de débit partagée en base (connexion, MFA, webhook, flux, rapports CSP, codes de contact) | `packages/db/src/ratelimit.ts` ; usages `auth.ts:64`, `mfa.ts:103`, `webhook.ts:71-76`, `feed/tokens.ts:180` ; dépend de `TRUSTED_PROXY_HOPS=1` derrière Apache (`packages/shared/src/env.ts:37`) | Non vérifiable sans Saturin |
| Garde SSRF sur les URL des cibles d'export, KoBo et fournisseur d'IA (HTTPS seul, adresses privées refusées, identifiants dans l'URL refusés, redirections refusées) | `packages/db/src/outbound.ts`, `apps/worker/integrations/src/urls.ts` ; risque résiduel de rebinding DNS documenté `outbound.ts:202` | Non vérifiable sans Saturin |
| `ALLOW_INSECURE_OUTBOUND=false` et `OUTBOUND_ALLOWED_PRIVATE_HOSTS` vide en production | `deploy/docker-compose.prod.yml:33-34` (valeurs par défaut) ; valeur réelle dans `deploy/.env` | Non vérifiable sans Saturin |
| Téléversements bornés : modèle 10 Mio, archive décompressée 50 Mio, PDF 50 Mio | `apps/worker/integrations/src/reports/service.ts:39`, `zip-limits.ts:11`, `reports/pdf.ts:14` | Non vérifiable sans Saturin |
| Exclusion des champs personnels avant stockage, purge de rétention | ADR-0011, ADR-0022, ADR-0027 ; `RETENTION_PURGE_CRON` vide par défaut (`deploy/docker-compose.prod.yml:36`) | Non vérifiable sans Saturin |

### 1.8 Sauvegardes, chiffrement, restauration

| Élément | Preuve | Classement |
|---|---|---|
| Sauvegarde quotidienne `pg_dump -Fc` (cron `/etc/cron.d/mdp-backup` 01:30 UTC) contrôlée par `pg_restore --list` | `deploy/scripts/backup.sh` ; Saturin 7 nov. | Installé et vérifié |
| Rétention locale 14 quotidiennes / 5 pré-déploiement | Saturin 7 nov. | Installé et vérifié |
| Sauvegarde avant chaque déploiement | `deploy/scripts/deploy.sh:43-48` ; déduit : un déploiement échoue sans ce fichier, et les déploiements réussissent (migrations 0080–0087) | Installé et vérifié |
| Test de restauration dans une base temporaire | `deploy/scripts/restore-test.sh` ; Saturin 7 nov. : 18 s, comptages identiques | Installé et vérifié |
| Chiffrement des sauvegardes (`age`) | Saturin 7 nov. : `age` absent du serveur | Absent |
| Copie hors serveur (`rclone`) | Saturin 7 nov. : `rclone` absent ; les sauvegardes partagent le disque du serveur (99 % plein le 7 nov.) | Absent |
| Copie chiffrée hors serveur de `deploy/.env` et `backup.env` (au moins deux détenteurs) | `docs/runbooks/reprise-apres-sinistre.md` §1, §5 | Non vérifiable sans Saturin |
| Sauvegarde de la configuration Apache (`/etc/apache2/mdp/`, vhosts) | `docs/runbooks/reprise-apres-sinistre.md` §1 | Non vérifiable sans Saturin |
| Instantanés du VPS chez l'hébergeur | Aucune preuve | Non vérifiable sans Saturin |
| Objectifs RPO 24 h / RTO 8 h | `docs/runbooks/reprise-apres-sinistre.md` (proposés, à valider avec l'OIM) | Présent mais non configuré |
| Retour arrière applicatif (`previous-release`) exercé | `docs/ops/production-deployment.md` « Incident et retour arrière » ; aucun exercice consigné | Non vérifiable sans Saturin |
| Sauvegarde, réinitialisation et retour arrière du laboratoire DHIS2 | Laboratoire inexistant | Absent |

### 1.9 CI/CD et analyses

| Élément | Preuve | Classement |
|---|---|---|
| Lint, typecheck, migrations, tests sur PostGIS, build | `.github/workflows/ci.yml` job `quality` | Installé et vérifié |
| Tests des garde-fous de déploiement, sauvegarde et supervision | `ci.yml` ; exécution locale du 14 nov. : 29/29 réussis (voir §5) | Installé et vérifié |
| Contrôle des licences (GPL/AGPL/SSPL bloquées) | `ci.yml` job `licenses`, `.github/scripts/check-licenses.mjs` | Installé et vérifié |
| `pnpm audit --prod --audit-level=high` bloquant, exceptions datées | `ci.yml` ; `security/audit-exceptions.json` (vide) ; test local de la porte : 5/5 | Installé et vérifié |
| Trivy sur les images MDP (`web`, `worker`, `tools`) : CRITICAL corrigible bloquant, HIGH listé | `ci.yml:148-163` ; `security/trivyignore` (vide) | Installé et vérifié |
| Trivy sur les images tierces (`postgis`, `pgbouncer`, `gotenberg`) | Exclu explicitement : `docs/runbooks/dependances-et-vulnerabilites.md` §5 | Absent |
| Trivy en modes `secret` et `misconfig` (Dockerfile, compose) | `ci.yml:160` : `--scanners vuln` seulement | Absent |
| SBOM (CycloneDX ou SPDX) publiée avec les images | Aucune étape | Absent |
| Recherche de secrets dans la CI (gitleaks) | Aucune étape ; exécution ponctuelle locale le 14 nov. sur 165 commits : 4 alertes, toutes des valeurs synthétiques de tests (`apps/worker/integrations/test/`), aucun secret réel | Absent |
| Analyse dynamique (OWASP ZAP) | Aucune étape | Absent |
| Analyse statique de sécurité (SAST) | Aucune étape | Absent |
| Campagne E2E Playwright sur données synthétiques | `ci.yml` job `e2e` | Installé et vérifié |
| Dependabot (npm, Docker, Actions, hebdomadaire) | `.github/dependabot.yml` ; PR #47 et #48 ouvertes | Installé et vérifié |
| Déploiement automatique de `main` après CI verte | `.github/workflows/deploy.yml` | Installé et vérifié |
| Actions épinglées par empreinte SHA | `ci.yml` : `actions/checkout@v4`, `docker/build-push-action@v6`… (étiquettes mobiles) | Absent |
| Image Trivy épinglée par digest | `ci.yml:156` : `aquasec/trivy:0.58.1` (étiquette) | Absent |

### 1.10 GitHub et secrets

| Élément | Preuve | Classement |
|---|---|---|
| Protection de `main` et contrôles requis | API GitHub 14 nov. : « Branch not protected » ; `BOARD.md` MDH-14 | Absent |
| Revue obligatoire avant fusion (CODEOWNERS) | Aucun fichier `CODEOWNERS` | Absent |
| Environnement `production` : secrets `DEPLOY_HOST`, `DEPLOY_USER`, `DEPLOY_SSH_KEY`, `DEPLOY_KNOWN_HOSTS` ; pas de relecteur requis (choix documenté) | `deploy.yml` ; `docs/ops/production-deployment.md:21-27` | Non vérifiable sans Saturin |
| Clé SSH de déploiement dédiée, sans phrase de passe, vérification stricte de l'hôte | `deploy.yml` (`StrictHostKeyChecking=yes`) ; nature de la clé côté serveur inconnue | Non vérifiable sans Saturin |
| Permissions minimales du `GITHUB_TOKEN` (`contents: read`, `packages: write` limité au job image) | `ci.yml:8-9, 128-131` ; `deploy.yml:17-20` | Installé et vérifié |
| Analyse de secrets et protection à l'envoi de GitHub, 2FA obligatoire de l'organisation | Réglages d'administration GitHub | Non vérifiable sans Saturin |
| Politique de signalement de vulnérabilité (`SECURITY.md`) | Aucun fichier | Absent |
| Secrets applicatifs dans `deploy/.env` (mode 600, hors dépôt) | `.gitignore:2-4` ; `docs/ops/production-deployment.md:38` | Non vérifiable sans Saturin |
| Historique du dépôt sans secret réel | gitleaks 8.21.2, 14 nov., 165 commits : 4 faux positifs | Installé et vérifié |

### 1.11 Agents et compétences du dépôt (`.claude/`)

| Élément | Preuve | Classement |
|---|---|---|
| 20 fiches d'agents (`.claude/agents/*.md`) | Branche `feature/mdh-passe-1`, non fusionnée ; `docs/mission-dhis2/TEAM.md` : « organisation préparée, non lancée en autonomie » | Présent mais non configuré |
| Compétence d'orchestration `mdp-dhis2-team` | `.claude/skills/mdp-dhis2-team/SKILL.md` ; aucune planification récurrente | Présent mais non configuré |
| Restriction des outils par agent | 13 fiches restreintes ; 7 sans liste d'outils (`analytics`, `data-core`, `design-system`, `frontend`, `ingestion`, `reviewer-qa`, `workflow-reports`), dont `reviewer-qa` décrit en lecture seule (CLAUDE.md §7) | Présent mais non configuré |
| Fichier de permissions partagé (refus de `git push` sur `main`, de `ssh`, de lecture de `.env`) | Aucun `.claude/settings.json` | Absent |
| Répertoires de travail parallèles ignorés par git | `.gitignore:45` (`.claude/worktrees/`), `git check-ignore` le 14 nov. | Installé et vérifié |

---

## 2. Écarts priorisés

### Critique (à traiter avant toute installation nouvelle et avant toute donnée réelle)

| N° | Écart | Action | Responsable | Dépendance |
|---|---|---|---|---|
| C1 | `main` non protégée alors que chaque commit de `main` part en production, sans relecteur requis sur l'environnement | Protéger `main` : PR obligatoire, une revue (Saturin), contrôles requis `quality`, `licenses`, `e2e`, trois `Image (…)`, pas de poussée forcée ; vérifier par l'API après réglage | DG (titulaire des droits GitHub) et Saturin | Aucune (MDH-14) |
| C2 | Sauvegardes uniquement locales, en clair, sur le disque du serveur (99 % plein le 7 nov.) : perte du serveur = perte des lots, commentaires, audit, réglages | Installer `age` et `rclone`, générer les clés `age` (au moins DG et Saturin), choisir un stockage hors site, renseigner `AGE_RECIPIENT`/`RCLONE_REMOTE`, puis restaurer une copie distante rapatriée | Saturin ; DG pour le stockage (coût, pays d'hébergement) | Décision DG sur le stockage hors site |
| C3 | Inventaire 0.0 non livré : RAM, CPU, pare-feu, SSH, membres du groupe `docker`, autres applications inconnus | Exécuter les commandes en lecture seule du §4 et déposer les sorties (masquées) dans ClickUp | Saturin | Aucune ; **préalable** au dimensionnement du laboratoire DHIS2 et à tout ajout de supervision |

### Majeur

| N° | Écart | Action | Responsable | Dépendance |
|---|---|---|---|---|
| M1 | Second facteur désactivé pour tous les rôles | Renseigner `MFA_REQUIRED_ROLES` (liste de `docs/runbooks/comptes-et-acces.md`) avant les données réelles | DG (décision), Saturin (réglage) | M2 (e-mail de réinitialisation MFA) |
| M2 | `SMTP_HOST` vide : aucune alerte ni notification e-mail de la plateforme | Choisir le relais SMTP, renseigner `SMTP_*`, tester | DG (fournisseur, coût), Saturin | Aucune |
| M3 | Deux clés d'API de supervision passées en clair ; contacts d'alerte de la DG non ajoutés ni testés | Régénérer les clés, ajouter les contacts, test d'alerte avec capture dans ClickUp | Saturin | Aucune |
| M4 | L'application se connecte avec le rôle propriétaire : les déclencheurs d'immuabilité de l'audit peuvent être désactivés | Créer `mdp_app` (runbook §4), adapter `DATABASE_URL` de `web`/`worker` (modification de `deploy/`, en PR relue par Saturin) | data-core (PR), Saturin (serveur) | Fenêtre de maintenance validée par la DG |
| M5 | Pas de journaux hors serveur ni d'export d'audit persistant ; rétention locale de quelques jours | Phase 1 : volume persistant pour `AUDIT_EXPORT_DIR`, `logrotate` Apache et sauvegarde, copie quotidienne chiffrée des journaux avec la sauvegarde | Saturin ; devops-sre (proposition en PR) | C2 |
| M6 | Aucune métrique (ADR-0015 proposé, pas de `/api/metrics`) ; aucun indicateur d'export DHIS2 | Spécifier les métriques sans charge utile (âge de dernière synchro, envois, échecs, files, durées), puis Prometheus + Alertmanager selon §3 | workflow-reports et analytics (code), devops-sre (spécification), DG (hébergement) | C3, M2 |
| M7 | Aucune recherche de secrets dans la CI | Ajouter gitleaks (binaire épinglé, liste d'exceptions limitée aux tests) au job `licenses` | devops-sre (PR `.github/`), Saturin (revue) | C1 recommandé |
| M8 | Purge des images non automatisée : le disque a atteint 99 % | Ajouter la purge bornée à `deploy.sh` (carte ouverte) et une alerte disque | Saturin (relecture), agent de développement (PR) | Aucune |
| M9 | Copie chiffrée de `deploy/.env` et accès de secours (deux détenteurs) non prouvés | Constater et consigner (sans contenu) | Saturin, DG | C2 |
| M10 | Durcissement système non constaté (pare-feu, SSH, fail2ban, mises à jour automatiques) | Constat §4, puis plan de correction | Saturin | C3 |

### Mineur

| N° | Écart | Action | Responsable | Dépendance |
|---|---|---|---|---|
| m1 | Conteneurs sans `no-new-privileges`, `cap_drop`, `pids_limit` ; `pgbouncer` sans `mem_limit` ; `gotenberg` sans rotation des journaux | PR sur `deploy/docker-compose.prod.yml`, testée dans le laboratoire | devops-sre (PR), Saturin | C3 |
| m2 | Actions GitHub et image Trivy épinglées par étiquette, pas par empreinte | Épingler par SHA/digest (Dependabot les met à jour) | devops-sre (PR), Saturin | Aucune |
| m3 | Images tierces non analysées ; pas de SBOM ; Trivy limité aux vulnérabilités | Étendre Trivy (images tierces, `misconfig`, SBOM CycloneDX en artefact) | devops-sre (PR), security-engineer (seuils) | m2 |
| m4 | `pg_stat_statements` et rotation des journaux de `db` inactifs (recréation de `db` non faite) | Recréer `db` en créneau calme après sauvegarde manuelle | Saturin | C2 |
| m5 | ADR-0020 affirme le PDF activé, Saturin constate le contraire | Corriger le statut de l'ADR ou activer le profil | Orchestrateur (doc), DG | Aucune |
| m6 | Pas de `SECURITY.md` ni de `CODEOWNERS` | Ajouter en PR | security-engineer, orchestrateur | C1 |
| m7 | 7 agents sans restriction d'outils, pas de fichier de permissions partagé | Proposer `.claude/settings.json` (refus push `main`, `ssh`, lecture `.env`) et listes d'outils | Orchestrateur, DG | Aucune |
| m8 | Sorties du `worker` non filtrées ; rebinding DNS résiduel documenté | Évaluer une liste d'hôtes autorisés en sortie (proxy ou pare-feu) avant les identifiants DHIS2 nationaux | security-engineer, Saturin | C3 |
| m9 | Test de retour arrière applicatif jamais consigné | Exercice dans le laboratoire puis en créneau calme | Saturin, release-manager | Laboratoire MDH-03 |

---

## 3. Outils à évaluer

**Limite de vérification.** Dans la session du 14 nov., la recherche web n'était pas disponible et la politique réseau refusait `github.com` (pages) et `raw.githubusercontent.com` (403). Seule la licence de gitleaks a été lue dans le fichier `LICENSE` de l'archive officielle v8.21.2 (MIT). Pour les autres, la licence indiquée est celle du dépôt amont, **à confirmer** en ouvrant l'URL citée avant toute adoption (contrôle à refaire par Saturin ou le security-engineer). Les consommations sont des ordres de grandeur pour une petite instance, à mesurer dans le laboratoire.

| Outil | Licence (URL) | Coût | RAM / CPU indicatifs | Recommandation | Pourquoi |
|---|---|---|---|---|---|
| Trivy | Apache-2.0, à confirmer — https://github.com/aquasecurity/trivy/blob/main/LICENSE | Gratuit (CI) | Exécuté dans la CI, rien sur le serveur | **Réutiliser l'existant** et l'étendre | Déjà en CI ; couvre aussi `misconfig`, `secret` et SBOM CycloneDX : évite Syft/Grype. Épingler l'image par digest. |
| Gitleaks | **MIT, vérifiée** (LICENSE de l'archive v8.21.2) — https://github.com/gitleaks/gitleaks/blob/master/LICENSE | Gratuit | CI, quelques secondes | **Adopter** (binaire épinglé dans la CI) | Déjà exécuté avec succès en local. Préférer le binaire à l'action GitHub officielle, dont les conditions pour les comptes d'organisation sont à vérifier. |
| Syft / Grype | Apache-2.0, à confirmer — https://github.com/anchore/syft/blob/main/LICENSE, https://github.com/anchore/grype/blob/main/LICENSE | Gratuit | CI | **Rejeter** (doublon) | Trivy produit déjà SBOM et analyse ; un seul outil, une seule liste d'exceptions. |
| OWASP ZAP | Apache-2.0, à confirmer — https://github.com/zaproxy/zaproxy/blob/main/LICENSE | Gratuit ; minutes GitHub Actions | ~1 à 2 Go (JVM) sur le runner | **Adopter** en CI (analyse passive « baseline ») | Cible : l'application démarrée par le job `e2e` sur données synthétiques ou le laboratoire. Jamais contre la production sans accord DG et Saturin. |
| Dependabot | Service GitHub hébergé (rien à distribuer) | Gratuit | Aucun | **Réutiliser l'existant** | Actif (PR #47, #48). Ajouter l'épinglage par SHA des actions. |
| Prometheus | Apache-2.0, à confirmer — https://github.com/prometheus/prometheus/blob/main/LICENSE | Gratuit (hébergement à décider) | ~150 à 400 Mo, faible CPU (rétention 15 j) | **Adopter**, après C3 et décision DG (ADR-0015) | Base des métriques DHIS2 et des files ; interface intégrée sans Grafana (exclu). |
| Alertmanager | Apache-2.0, à confirmer — https://github.com/prometheus/alertmanager/blob/main/LICENSE | Gratuit | ~30 à 60 Mo | **Adopter** avec Prometheus | Nécessite un canal d'envoi : dépend de M2 (SMTP). |
| node-exporter | Apache-2.0, à confirmer — https://github.com/prometheus/node_exporter/blob/master/LICENSE | Gratuit | ~15 à 30 Mo | **Adopter** avec Prometheus | Disque, mémoire, charge de l'hôte partagé (incident du 7 nov.). Lier sur la boucle locale ou le réseau interne. |
| postgres-exporter | Apache-2.0, à confirmer — https://github.com/prometheus-community/postgres_exporter/blob/master/LICENSE | Gratuit | ~20 à 40 Mo | **Adopter** avec Prometheus | Connexions, verrous, taille ; compte en lecture seule `pg_monitor`. |
| cAdvisor | Apache-2.0, à confirmer — https://github.com/google/cadvisor/blob/master/LICENSE | Gratuit | ~100 à 250 Mo, CPU notable | **Rejeter** pour l'instant | Montages privilégiés (socket Docker, `/sys`) sur un hôte partagé ; `docker stats`, sondes et node-exporter suffisent à ce stade. |
| blackbox-exporter | Apache-2.0, à confirmer — https://github.com/prometheus/blackbox_exporter/blob/master/LICENSE | Gratuit | ~15 à 30 Mo | **Réutiliser l'existant** (UptimeRobot) ; adopter seulement avec Prometheus | Intérêt principal : expiration TLS si le plan UptimeRobot ne la couvre pas. |
| Fluent Bit | Apache-2.0, à confirmer — https://github.com/fluent/fluent-bit/blob/master/LICENSE | Gratuit | ~10 à 50 Mo | **Phase 2**, seulement si un stockage central est décidé | Inutile sans destination ; en phase 1, `json-file` + `logrotate` + copie chiffrée. |
| Stockage de journaux : VictoriaLogs | Apache-2.0 (édition libre), à confirmer — https://github.com/VictoriaMetrics/VictoriaLogs/blob/master/LICENSE | Gratuit | ~50 à 200 Mo, binaire unique | **Option phase 2** (décision DG) | Léger, recherche simple ; ne pas utiliser les fonctions de l'édition entreprise. |
| Stockage de journaux : OpenSearch | Apache-2.0, à confirmer — https://github.com/opensearch-project/OpenSearch/blob/main/LICENSE.txt | Gratuit, mais ressources élevées | JVM ≥ 1 à 2 Go de tas, plusieurs Go d'hôte | **Rejeter** sur le serveur partagé | Disproportionné pour le volume et la mémoire disponible. |
| Stockage de journaux : fichiers + rotation | `logrotate` (GPL-2.0, paquet système déjà présent, non distribué par le projet), option `json-file` de Docker | Gratuit | Négligeable | **Réutiliser l'existant** (phase 1) | Déjà en place pour 3 conteneurs ; compléter `db`, `gotenberg`, Apache, sauvegarde, et copie hors serveur. Pas de recherche centralisée. |
| Lynis | **GPL-3.0** — https://github.com/CISOfy/lynis/blob/master/LICENSE | Gratuit | Exécution ponctuelle | **Décision DG** | Hors politique (ADR-0003). Question : exécution ponctuelle par Saturin, comme outil d'audit non intégré ni distribué ? Ne pas l'ajouter au dépôt ni à la CI. |
| docker-bench-security | Apache-2.0, à confirmer — https://github.com/docker/docker-bench-security/blob/master/LICENSE.md | Gratuit | Exécution ponctuelle (lecture, droits Docker) | **Adopter** en audit ponctuel par Saturin | Si la licence confirmée n'est pas permissive : décision DG comme Lynis. |
| testssl.sh | **GPL-2.0**, à confirmer — https://github.com/testssl/testssl.sh/blob/3.2/LICENSE | Gratuit | Exécution ponctuelle depuis un poste externe | **Décision DG** | Hors politique. Alternative sans distribution : service en ligne d'analyse TLS (conditions d'utilisation à vérifier). |
| CIS PostgreSQL Benchmark | Document CIS sous conditions d'usage non commercial (CC BY-NC-SA annoncé), à confirmer — https://www.cisecurity.org/benchmark/postgresql | Gratuit sous conditions | Lecture et requêtes en lecture | **Décision DG** | Usage dans une prestation commerciale à valider ; alternative : liste de contrôle interne fondée sur la documentation PostgreSQL. |
| age (chiffrement des sauvegardes, prérequis C2) | BSD-3-Clause, à confirmer — https://github.com/FiloSottile/age/blob/main/LICENSE | Gratuit | Négligeable | **Adopter** (script déjà prêt) | `deploy/scripts/backup.sh` le gère ; manquant sur le serveur. |
| rclone (copie hors site, prérequis C2) | MIT, à confirmer — https://github.com/rclone/rclone/blob/master/COPYING | Gratuit (stockage distant payant) | Négligeable | **Adopter** (script déjà prêt) | Idem ; le coût du stockage relève de la DG. |

**Mémoire cumulée de la pile proposée** (Prometheus, Alertmanager, node-exporter, postgres-exporter) : environ 250 à 550 Mo. À comparer à la RAM libre réelle (inconnue, C3) et au besoin du laboratoire DHIS2, qui ne doit pas être placé sur le serveur partagé de production tant que l'inventaire 0.0 n'est pas livré.

---

## 4. Vérifications à confier à Saturin (lecture seule)

Consignes : aucune modification ; exécuter en compte d'exploitation ; **masquer** adresses IP publiques, noms d'utilisateurs personnels et toute valeur de secret avant dépôt dans ClickUp ; ne jamais afficher le contenu de `deploy/.env` ni de `backup.env`. Raccourci `dc` : celui de `docs/runbooks/supervision.md` §2.

**Système et ressources**
```bash
uname -r; cat /etc/os-release | head -4; uptime
nproc; free -h; swapon --show
df -h /; df -i /; du -sh /opt/oim-madagascar/backups /var/lib/docker 2>/dev/null
timedatectl | grep -E 'synchronized|NTP'
systemctl list-units --type=service --state=running --no-pager   # autres applications du VPS
```

**Docker**
```bash
docker version --format '{{.Server.Version}}'; docker compose version
docker info --format '{{.SecurityOptions}} {{.LoggingDriver}} {{.LiveRestoreEnabled}}'
sudo cat /etc/docker/daemon.json 2>/dev/null
docker system df
docker stats --no-stream --format 'table {{.Name}}\t{{.MemUsage}}\t{{.CPUPerc}}'
docker ps --format 'table {{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}'
docker inspect $(docker ps -q) --format '{{.Name}} mem={{.HostConfig.Memory}} user={{.Config.User}} ro={{.HostConfig.ReadonlyRootfs}} sec={{.HostConfig.SecurityOpt}} log={{.HostConfig.LogConfig.Config}}'
docker network inspect mdp_backend --format '{{.Name}} internal={{.Internal}}'
getent group docker
```

**Réseau, pare-feu, accès**
```bash
sudo ss -tlnp; sudo ss -ulnp
sudo ufw status verbose; sudo iptables -S | head -60; sudo nft list ruleset 2>/dev/null | head -60
sudo sshd -T | grep -Ei '^(port|permitrootlogin|passwordauthentication|kbdinteractiveauthentication|pubkeyauthentication|allowusers|allowgroups|maxauthtries)'
getent group sudo; awk -F: '$3>=1000 && $7!~/nologin|false/ {print $1}' /etc/passwd
systemctl is-active fail2ban && sudo fail2ban-client status
systemctl is-enabled unattended-upgrades; cat /etc/apt/apt.conf.d/20auto-upgrades
apt list --upgradable 2>/dev/null | grep -c security
```

**Apache et TLS**
```bash
sudo apache2ctl -S; sudo apache2ctl -M | grep -E 'headers|ssl|security2|rewrite'
grep -RhE '^\s*(ServerTokens|ServerSignature|TraceEnable)' /etc/apache2/
sudo certbot certificates; systemctl list-timers | grep -i certbot
echo | openssl s_client -connect oim-madagascar.carebusinessconsulting.com:443 -servername oim-madagascar.carebusinessconsulting.com 2>/dev/null | openssl x509 -noout -dates
ls /etc/logrotate.d/ | grep -Ei 'apache|mdp'
```

**Base, sauvegardes, journaux**
```bash
dc exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -XAt' <<'SQL'
SHOW shared_preload_libraries; SHOW shared_buffers; SHOW log_parameter_max_length; SHOW statement_timeout;
SELECT rolname, rolsuper, rolcanlogin FROM pg_roles WHERE rolname NOT LIKE 'pg\_%';
SELECT current_user, has_table_privilege(current_user, 'audit_events', 'UPDATE');
SQL
docker inspect -f '{{.Created}}' $(docker ps -qf label=com.docker.compose.service=db)
cat /etc/cron.d/mdp-backup; ls -lt /opt/oim-madagascar/backups | head -5; tail -5 /var/log/mdp-backup.log
stat -c '%a %U %n' /opt/oim-madagascar/deploy/.env /opt/oim-madagascar/deploy/backup.env
grep -c . /opt/oim-madagascar/deploy/.env >/dev/null; grep -E '^(MFA_REQUIRED_ROLES|ALLOW_INSECURE_OUTBOUND|OUTBOUND_ALLOWED_PRIVATE_HOSTS|AUDIT_EXPORT_DIR|RETENTION_PURGE_CRON|TRUSTED_PROXY_HOPS|DB_MEM_LIMIT|COMPOSE_PROFILES)=' /opt/oim-madagascar/deploy/.env
command -v age rclone; journalctl --disk-usage
cat /opt/oim-madagascar/current-release /opt/oim-madagascar/previous-release 2>/dev/null
```
(La ligne `grep -E` n'affiche que des réglages non secrets ; vérifier avant collage.)

**GitHub (titulaire des droits d'administration)** : protection de `main` et contrôles requis ; analyse de secrets et protection à l'envoi activées ; 2FA obligatoire dans l'organisation ; règles de l'environnement `production` (branches autorisées) ; liste des clés de déploiement et des détenteurs d'accès administrateur.

---

## 5. Tests réellement exécutés pour cet inventaire (14 nov. 2026)

| Commande | Résultat |
|---|---|
| `node --test .github/scripts/deploy.test.mjs .github/scripts/backup.test.mjs .github/scripts/monitoring-setup.test.mjs` (forme utilisée par la CI) | 29 tests, 29 réussis |
| `node --test .github/scripts/` (répertoire) | Échec : Node 22 n'accepte pas un répertoire en argument ; ce n'est pas un défaut des scripts, utiliser la forme ci-dessus |
| `node --test scripts/audit-check.test.mjs` | 5 tests, 5 réussis |
| Lecture des licences en ligne | Impossible (403 de la politique réseau) ; seule gitleaks est vérifiée |

Non exécuté : aucune commande serveur, aucun conteneur (registres bloqués dans la session), aucune exécution de Trivy ou ZAP. Seule la CI d'une PR fait foi pour ces analyses.
