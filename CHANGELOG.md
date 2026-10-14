# Journal des modifications

Toutes les évolutions notables de MDP. Format : [Keep a Changelog](https://keepachangelog.com/fr/1.1.0/), versionnage : [SemVer](https://semver.org/lang/fr/) (règles du projet : `docs/decisions/0014-versionnage-semantique.md`). Chaque PR ajoute ses entrées sous « Non publié » ; la publication suit `docs/runbooks/publier-une-version.md`.

Rubriques : **Ajouté**, **Modifié**, **Corrigé**, **Sécurité**, **Retiré**, et **Exploitation** (ce que l'exploitant doit faire en déployant : variables, scripts, migrations).

## [Non publié]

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

[Non publié]: https://github.com/CARE-BUSINESS-CONSULTING/oim-madagascar/compare/v1.2.0...HEAD
[1.2.0]: https://github.com/CARE-BUSINESS-CONSULTING/oim-madagascar/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/CARE-BUSINESS-CONSULTING/oim-madagascar/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/CARE-BUSINESS-CONSULTING/oim-madagascar/releases/tag/v1.0.0
