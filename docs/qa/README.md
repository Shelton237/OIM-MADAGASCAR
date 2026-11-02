# Recette et qualité — index

Documents de recette de MDP, tenus par l'agent `reviewer-qa` (lecture seule sur le code applicatif). Un document par usage ; les comptes rendus datés ne sont jamais réécrits.

| Document | Contenu | Quand l'utiliser |
|---|---|---|
| `matrice-srs.md` | Une ligne par exigence du cahier des charges (SRS MDP-SRS-001 : 97 exigences R-xx, livrables du §14.1, questions ouvertes du §13) avec statut, preuve dans le dépôt et consigne de recette ; synthèse par statut et arbitrages proposés | Avant chaque séance de recette avec l'OIM ; à mettre à jour dans la PR qui change le statut d'une exigence |
| `pv-recette-modele.md` | Modèle de procès-verbal de recette : en-tête, périmètre, cas par processus métier (comptes, KoBo/XLSForm, validation, indicateurs, carte, rapports/export/PowerPoint, notifications, exploitation, expérience utilisateur) avec Attendu / Constaté / Verdict / Réserve, réserves, décision, signatures | Copier en `pv-recette-<version>-<date>.md` pour chaque séance ; l'exemplaire signé est archivé hors dépôt |
| `recette-e2e.md` | Campagne Playwright automatisée (job CI `e2e`) : scénarios, exécution locale, lecture d'un échec, archivage par version | À chaque PR ; au moment de figer une version |
| `recettes/<version>-<date>.md` | Compte rendu généré de la campagne E2E de chaque version publiée (preuve de recette automatisée) | Référence du PV ; ne pas éditer à la main |
| `smoke-2026-10-08.md` | Recette manuelle datée de la première démonstration | Historique |

Procédure de recette manuelle : parcourir le PV sur l'instance de démonstration avec les quatre comptes de démonstration (administrateur, chef de projet, analyste pays, validateur siège), consigner date, version, résultats et captures ; les écarts deviennent des réserves du PV et des tâches ClickUp (CLAUDE.md §6.7).
