# Programme MDP–DHIS2 — équipe Claude Code et charte d'exécution

**Statut :** organisation préparée, non lancée en autonomie. Cette équipe de **20 agents** (7 existants + 13 nouveaux) est disponible dans `.claude/agents/` dès que la branche est intégrée ou chargée localement. Les sous-agents ne sont **pas** des processus permanents et ne se délèguent pas eux-mêmes d'autres sous-agents. **La session Claude Code principale orchestre les appels aux agents** au moyen de son mécanisme de délégation, selon les outils et permissions réellement disponibles.

## Chaîne de responsabilité

- **Direction CBC** : priorités, contrat, budget, arbitrages, validation de fusion, accord préalable pour contact officiel/accès réels/transmission nationale.
- **Session Claude Code principale** : orchestre, crée les tâches, assigne les sous-agents à périmètre non chevauchant, synthétise les livrables et ouvre les PR. Ne peut pas supposer qu'une sous-tâche tourne après la fin de la session.
- **delivery-lead** : PMO délégué; établit découpage, RACI, état d'avancement et alertes. Remonte ses propositions à la session principale, ne lance pas lui-même des agents.
- **Saturin** : revue et exploitation; seul habilité selon CLAUDE.md à intervenir sur le serveur et le déploiement après autorisations. La création d'un agent devops-sre ne change pas ce rôle.
- **Agents experts** : produisent leur analyse ou leurs modifications en branches/PR selon les propriétaires de fichiers.

## Roster et responsabilités

| Agent | Fonction | Sortie attendue | Propriété / interfaces |
|---|---|---|---|
| `delivery-lead` | Chef de projet, PMO | Tableau des tâches, risques, synthèse | Pilotage docs/mission-dhis2 |
| `business-analyst` | Analyste métier AMI/contrat/SRS | Exigences testables, questions ateliers | requirements |
| `solution-architect` | Architecte solution | HLD, contrats API, ADR proposés | architecture |
| `dhis2-specialist` | Expert fonctionnel/technique DHIS2 | Préflight métadonnées, mappings et cas tests | dhis2 ; code via workflow-reports |
| `dtm-data-governance` | Data steward DTM/FMP | Dictionnaire, lignage, qualité | data ; code via ingestion/analytics |
| `data-core` | Backend, DB, auth, permissions | Migrations, modèles, schémas, tests | packages/db, packages/shared, routes core |
| `ingestion` | Ingestion KoBo et géographie | Normalisation et intégrité des sources | worker ingestion, routes ingestion |
| `analytics` | Indicateurs et agrégations | Mesures valides et reproductibles | worker analytics, routes analytics |
| `workflow-reports` | Backend intégration / rapport / DHIS2 | Connecteur et API d'export opérationnels | worker integrations, routes integrations |
| `frontend` | Développeur front | Interface d'admin claire et accessible | features/admin, app pages |
| `design-system` | Responsable composants et tokens | Design system, revue de conformité | styles tokens et UI primitives |
| `ux-product-designer` | Product UX/UI | Parcours, wireframes, microcopie | design specs, pas CSS ni code |
| `devops-sre` | DevOps & fiabilité | Lab isolé, observabilité, scripts non-prod | lab via PR, revue de Saturin |
| `security-engineer` | Application Security | Threat model, constats et plan de correction | security docs, revue code |
| `privacy-officer` | Protection des données | Registre et questions de conformité | privacy docs |
| `integration-qa` | QA de contrat DHIS2 | Tests mock et laboratoire, preuves | tests DHIS2 et qa |
| `reviewer-qa` | Revue transversale / test fonctionnel | Constats vérifiés, test de non-régression | revue transverse, docs/qa |
| `performance-engineer` | Performance / capacité | Benchmarks synthétiques, p95, limites | scripts/loadtest, performance |
| `documentation-trainer` | Documentation, formation, transfert | Guides utilisateurs et administrateurs | training, handover |
| `release-manager` | Préparation des livraisons | Checklists, GO/NO-GO argumenté | release, pas de déploiement |

## Propriété des fichiers — règle de priorité

1. `data-core` est propriétaire exclusif de `packages/db`, `packages/shared` et des migrations.
2. `workflow-reports` est propriétaire de `apps/worker/integrations` **sauf fichiers de nouveaux tests DHIS2** assignés individuellement à `integration-qa`; pas de modifications parallèles d'un même fichier.
3. `frontend` implémente `features/admin/export/`; `ux-product-designer` produit les spécifications, et `design-system` seul modifie les tokens et composants UI de base.
4. `ingestion` et `analytics` restent propriétaires de leurs domaines actuels; pas de copie de leur logique dans l'intégration.
5. `devops-sre` prépare et documente le laboratoire, sans droit implicite sur le déploiement réel. Saturin relit toute modification `deploy/` ou `.github/`.
6. `reviewer-qa` ne modifie pas les sources applicatives; les tests interop créés par `integration-qa` sont relus, pas réécrits en parallèle.
7. Les fichiers `CLAUDE.md`, `CHANGELOG.md`, `docs/architecture.md` et autres fichiers transverses sont modifiés **séquentiellement par l'orchestrateur principal** après consolidation.

## Flux d'une tâche

1. La session principale relit `CLAUDE.md`, puis ce fichier, `BOARD.md` et l'état GitHub/CI réel.
2. `delivery-lead` prépare la prochaine tranche; la session principale sélectionne les agents requis (pas tous les 20 à chaque tâche).
3. `business-analyst` et `dhis2-specialist` séparent **exigence confirmée** / **hypothèse** / **décision institutionnelle attendue**.
4. Architecte et UX définissent interfaces et invariants; le propriétaire code sur branche non-main; QA écrit les tests indépendants.
5. `security-engineer`, `privacy-officer` et `reviewer-qa` vérifient leurs gates; `release-manager` prépare verdict GO/NO-GO.
6. La session principale ouvre PR, conserve preuves, informe la DG; **ni fusion ni deployment sans validation de la DG et revue de Saturin**.

## Cadence de comptes rendus (à chaque session Claude lancée)

- **Début de session** : SHA de main, PR ouvertes, plan de la tranche, blocages.
- **Après chaque PR** : objectifs, fichiers, tests exécutés ou non, impacts métier, sécurité, risques, revue demandée.
- **Fin de session** : tableau des tâches mis à jour, décisions en attente, liens PR, prochaine commande. Un rapport 'hebdomadaire' ne peut être produit automatiquement que si une orchestration/scheduling externe est explicitement mise en place.
- **Indicateurs de pilotage** : tâches P0 faites / total, PR validées, nombre de tests passés, scénarios DHIS2 mock/lab/national séparés, défauts bloquants, décisions externes en attente.

## Définition de terminé (DoD)

Une tâche n'est « terminée » que si : exigence et critère d'acceptation tracés, code/tests/docs présents, sécurité & confidentialité revues, CI validée ou limitation explicite, démonstration synthétique reproductible, absence de secrets et de déploiement non approuvé. Le raccordement national **n'est jamais** considéré terminé sur la seule base d'un test avec FakeDhis2.

## Périmètre pré-ateliers

**Autorisé** : labo DHIS2 isolé, jeux synthétiques, console, mappings configurables, metadata preflight optionnel, suivi, erreurs, documentation, simulations. **Réservé** : UID nationaux définitifs, flux individuels, autorisations de partage, activation des suppressions distantes, credentials nationaux, mise en service réelle et changements contractuels. Voir `DECISIONS.md`.
