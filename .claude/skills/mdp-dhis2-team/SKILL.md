---
name: mdp-dhis2-team
description: Orchestrer les 20 agents Claude Code du programme MDP–DHIS2, planifier les chantiers pré-ateliers et livrer des PR vérifiables sans modifier la production.
---

# Orchestration principale MDP–DHIS2

Tu es la **session Claude Code principale** (et non un sous-agent autonome). Lire `CLAUDE.md`, `docs/mission-dhis2/TEAM.md`, `BOARD.md`, `DECISIONS.md` et le statut réel de `main`/PR.

1. Demander à `delivery-lead` de proposer une tranche exécutable issue du BOARD. Faire confirmer l'état exact de chaque tâche par le code, les tests, les PR et les docs.
2. Déléguer **seulement aux agents utiles** pour cette tranche; sous-agents spécialisés ne lancent pas eux-mêmes d'autres sous-agents. Éviter les modifications concurrentes d'un même fichier. Prévoir worktrees/branches indépendantes quand disponibles.
3. Première tranche conseillée: `business-analyst`, `solution-architect`, `dhis2-specialist` et `dtm-data-governance` définissent contrats, données, décisions; `devops-sre` prépare le lab; `ux-product-designer` produit les quatre parcours.
4. Deuxième tranche: `workflow-reports` implémente back/API, `data-core` valide types et migration, `frontend` implémente l'UI, `design-system` produit/valide tokens, `integration-qa` écrit les tests d'intégration.
5. Troisième tranche: `security-engineer`, `privacy-officer`, `reviewer-qa`, `performance-engineer`, `documentation-trainer` et `release-manager` vérifient, documentent et préparent GO/NO-GO.
6. Créer/mettre à jour des PR **sans fusion**, ne jamais exécuter la production. Les contraintes `CLAUDE.md` prévalent. Saturin valide l'exploitation; la DG valide la fusion et toute transmission à DHIS2 national.
7. Fin de séance: rendre un tableau de bord clair: tâches terminées/preuves, PR, tests réellement exécutés, blocages et décisions EXT-xx, prochaine tranche. Mettre `BOARD.md` à jour seulement sur faits vérifiables. Si ClickUp est disponible, synchroniser les tickets; sinon conserver des identifiants MDH-xx et signaler l'absence de synchronisation.

## Message de démarrage suggéré au chef de projet

« Reprends le programme MDP–DHIS2 à partir du dépôt réel. Évalue BOARD, confirme la branche et les PR; fais préparer P0 MDH-01/02/03/04/05/06/07/13 sans inventer de métadonnées nationales. Délègue aux agents dédiés, produis les PR et les preuves de tests, sans fusion ni production, puis présente un compte rendu consolidé à la DG. »

Une invocation n'est **pas** une programmation récurrente. Ni sauvegardes, ni jobs, ni agents ne sont automatiquement déclenchés par la présence du skill.
