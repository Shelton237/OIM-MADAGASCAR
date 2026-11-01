# Contre-analyse et feuille de route

Source : document ClickUp « MDP — Contre-analyse technique et feuille de route (oct. 2026) », repris et complété ici le 13 oct. 2026 (version 1.2.0). **Ce fichier fait foi** ; ClickUp porte le suivi des tâches. Mettre à jour le statut des lignes dans la PR qui les traite.

## 1. Synthèse

MDP est un projet **sain et modulaire** : monorepo découpé par domaine, migrations versionnées et réversibles, CI complète (dont vérification des licences), secrets hors dépôt, configuration plutôt que code en dur. La contre-analyse ne repart pas de zéro : elle nomme les écarts par rapport à l'état de l'art et **les trie**.

### Règle des 3 priorités

| Priorité | Sens | Exemples |
|---|---|---|
| **P1** | Avant de montrer à l'OIM comme produit / avant la vraie production | Sécurité, sauvegarde testée, supervision minimale, contrats signés |
| **P2** | Dès que l'OIM fournit ses éléments | KoBo réel, référentiel géographique officiel, champs personnels, gabarits de rapport |
| **P3** | Confort et dette | Malgache, tests de charge poussés, refactorings |

### Ce qui est déjà bon (à ne pas défaire)
Découpage `apps/web`, `apps/worker/{core,ingestion,analytics,integrations}`, `packages/{db,shared}` ; propriétaires par domaine ; migrations réversibles ; CI lint/typecheck/tests PostGIS/build/licences/images ; jeton KoBo chiffré ; audit ; rien en dur.

### Rôles (ADR-0013)
Fabrice décide et fait le lien OIM ; l'agent de développement code, teste, documente et versionne ; Saturin relit et exploite. Le projet est donc conçu pour être repris par un agent **sans mémoire** : le dépôt se documente lui-même (`CLAUDE.md`).

## 2. Architecture et modularité

| Écart | Action | Priorité | Statut |
|---|---|---|---|
| `packages/shared` peut devenir un fourre-tout | Règle écrite : types, zod, constantes, fonctions pures, aucune dépendance base/réseau (CLAUDE.md, agent data-core) | P3 | fait (règle) |
| Logique métier dans certaines routes | Vérifier route par route ; une route = authentifier, valider, appeler un service | P3 | à faire |
| Domaines qui lisent les tables des autres | Passer par une fonction exposée ; signalé en revue | P3 | à faire |
| Docs d'API en retard sur le code | `docs/api/workflow.md` (records/history), `docs/api/integrations.md` (`dataState.submissions`) ; à terme générer depuis zod | P2 | à faire |
| Pas de schéma d'ensemble | `docs/architecture.md` | P3 | fait |

## 3. Sécurité et protection des données

| Écart | Action | Priorité | Statut |
|---|---|---|---|
| Pas de revue de sécurité indépendante | Revue OWASP Top 10 (agent reviewer-qa + revue humaine), corrections | P1 | à faire |
| CSP en `Report-Only` | Appliquée avec nonce par requête (ADR-0026, nov. 2026) ; reste : retirer `'unsafe-inline'` des styles (rapports de la politique stricte) | P1 | fait (résidu styles) |
| En-têtes Apache | Appliquer `deploy/apache/security-headers.conf`, `ServerTokens Prod` | P1 | à faire (Saturin) |
| Données personnelles | Liste `excludeFields` validée par le point focal protection des données OIM ; rétention de la file pg-boss | P2 | outil fait, liste à obtenir |
| Responsable du traitement, lieu d'hébergement (loi malgache 2014-038, politique OIM) | Décision écrite avec l'OIM | P1 | à décider (Fabrice) |
| Connexion OIM (Entra ID / OIDC) | Fournisseur supplémentaire sur la session serveur (ADR-0006) | P2 | à faire si demandé |
| Comptes à adresses réelles dans la base de démo | Nettoyage | P1 | à faire (Saturin) |
| Vulnérabilités des dépendances | `pnpm audit` / Dependabot en CI | P2 | à faire |

## 4. Versionnage et livraison

| Écart | Action | Priorité | Statut |
|---|---|---|---|
| Version 0.1.0 figée, ni balise ni journal | SemVer, `CHANGELOG.md`, balises `vX.Y.Z`, runbook de publication (ADR-0014) | P1 | fait (1.2.0) |
| Déploiement manuel par archive | Livraison continue : images GHCR + déploiement automatique de `main` (ADR-0017) | P1 | fait (Saturin, 13 oct.) |
| Images construites sur le serveur | Registre d'images (GHCR) et build en CI, puis `pull` sur le serveur | P3 | fait (Saturin) |
| Retour arrière | Images par digest, `previous-release`, sauvegarde avant chaque déploiement (`docs/runbooks/deploiement.md` §5) | P1 | fait |

## 5. Organisation du travail

| Écart | Action | Priorité | Statut |
|---|---|---|---|
| Règles éparses (`TEAM.md`, `SPRINT2.md`) | `CLAUDE.md` racine, agents `.claude/agents/`, ADR | P1 | fait |
| Revue non obligatoire techniquement, alors que `main` part en production automatiquement | Protection de `main` sur GitHub : PR obligatoire, contrôles requis, 1 approbation | P1 | à faire (Fabrice, réglage GitHub) |
| Bugs remontés de façon informelle | Liste ClickUp « Bugs & améliorations » ; chaque bug = description, étapes, capture, version | P1 | à créer |
| Gabarit de PR | `.github/pull_request_template.md` | P3 | fait |
| Contrat avec le prestataire de revue/exploitation (PI, confidentialité, dépôt du code) | Signature | P1 | à vérifier (Fabrice) |

## 6. Exploitation et supervision

| Écart | Action | Priorité | Statut |
|---|---|---|---|
| Pas de supervision | Prometheus + Alertmanager + exporters, tableaux Perses ou interface Prometheus (pas Grafana, AGPL) — ADR-0015 | P1 | proposé |
| Métriques applicatives | `/api/metrics` protégé, métriques worker (files, rattrapage, quarantaine, recalculs) | P1 | à faire |
| Sauvegardes non automatisées, jamais restaurées | Cron quotidien + copie chiffrée hors serveur + test de restauration trimestriel (`docs/runbooks/reprise-apres-sinistre.md`) | P1 | procédure faite, à mettre en place |
| Point unique de panne (serveur partagé) | Hébergement de la production OIM à décider ; RPO 24 h / RTO 8 h proposés | P1 | à décider |
| Journaux | JSON structurés, rotation Docker, consultation documentée | P2 | à faire |
| Disponibilité | Sonde externe sur `/api/health` | P1 | à faire |

## 7. Tests et qualité

| Écart | Action | Priorité | Statut |
|---|---|---|---|
| Pas de test de bout en bout | Playwright sur les parcours clés (connexion, validation d'un lot, export, rapport) en CI | P2 | à faire |
| Charge non mesurée (SRS : 50 utilisateurs, < 3 s) | Scénario k6 (AGPL : à n'utiliser que comme outil, hors produit) ou autocannon (MIT) sur l'instance de démo | P2 | à faire |
| Couverture non mesurée (cible ≥ 70 % logique métier, R-NF-22) | Rapport de couverture Vitest en CI | P3 | à faire |
| Tests KoBo uniquement contre un faux serveur | Recette sur le compte réel de l'OIM (projet de test) | P2 | dépend OIM |
| Contrôle visuel | Captures clair/sombre, 1440 et 360 px des écrans touchés dans chaque PR d'interface | P3 | règle écrite |

## 8. Dette, risques et angles morts

| Sujet | Constat | Action | Priorité |
|---|---|---|---|
| Couleurs en dur hors jetons | ~113 occurrences (connexion, FMP, carte, tableaux) | Résorption, `docs/design-system.md` §4 | P3 (P1 si charte OIM) |
| Révision KoBo d'un lot déjà validé | Le lot repasse « en revue » (photographie de la composition, ADR-0019, statut proposé) | Faire confirmer la règle par l'OIM (alternative : simple signalement) | P2 |
| Regroupement en lots | Règle par défaut hebdomadaire / par formulaire | Confirmer avec l'OIM | P2 |
| Pièces jointes KoBo (« Copier ») | Non implémenté (affiché « bientôt ») | Implémenter si l'OIM en a besoin | P3 |
| Reprise après sinistre | Aucune restauration testée | Test trimestriel | P1 |
| Continuité humaine | Accès critiques détenus par peu de personnes | Deux personnes au moins sur chaque accès (`reprise-apres-sinistre.md` §5) | P1 |
| Modèle économique de l'après-livraison | Maintenance, hébergement, évolutions non chiffrés | Proposition de contrat annuel | P1 (Fabrice) |
| Coûts d'exploitation | IA, messagerie, hébergement, stockage croissant | Estimation et refacturation | P2 |
| Langues | FR/EN ; besoin du malgache non vérifié | Demander à l'OIM avant d'investir | P3 |
| Contrats et PI | Propriété intellectuelle, confidentialité, dépôt du code | Vérifier les signatures | P1 |

## 9. Dépendances OIM (rappel)

URL du serveur KoBo et jeton d'un compte de service ; identifiants et XLSForm des formulaires ; droit de configurer les REST Services ; soumissions d'exemple anonymisées et volumes ; frontières COD-AB et codes ; liste des sites ; champs personnels à exclure et avis protection des données ; rôle de chaque question et indicateurs attendus ; règle de regroupement en lots et relecteurs ; charte graphique (question 17) ; adresse IP à autoriser si leur serveur filtre.
