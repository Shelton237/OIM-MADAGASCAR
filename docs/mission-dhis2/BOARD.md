# MDP–DHIS2 — backlog initial de préparation (pré-ateliers)

Révision du 14 novembre 2026 (fin de première séance). États établis sur preuves (fichiers, PR, runs CI) ; « fait » ne vaut pas fusion. État à actualiser à partir de preuves GitHub, jamais par présomption. Priorités P0 avant démonstration, P1 avant pilote, P2 améliorations.

| ID | Priorité | Travail | Pilote technique / appuis | Critère de terminé (vérifiable) | Dépendances | État |
|---|---|---|---|---|---|---|
| MDH-01 | P0 | Inventorier le code, contrats existants, migrations, tests et PR ouvertes | delivery-lead / business-analyst, architecte | Matrice de réutilisation + risques, commit de base documenté | Aucune | Fait (14 nov.) : `requirements/inventaire.md`, `matrice-exigences.md` |
| MDH-02 | P0 | Spécifier contrat d'import DHIS2 et catalogue des métadonnées à vérifier | dhis2-specialist / solution-architect | Spécification et cas de rejet + décisions explicites inconnues | MDH-01 | Fait (14 nov.) : `dhis2/` (audit, contrat, préflight, gabarit) |
| MDH-03 | P0 | Préparer un laboratoire DHIS2 isolé et reproductible, exclusivement synthétique | devops-sre / integration-qa, Saturin reviewer | Démarrage documenté, healthcheck, jeu importable, reset, limites ressources et licences vérifiées | MDH-02 | Fait sous réserve de revue (PR #58) : DHIS2 2.41.1 réel, 10/10 scénarios (run 43566989537) |
| MDH-04 | P0 | Compléter console de configuration d'une cible (création, édition, secret, test) | frontend / workflow-reports, ux, design-system | Parcours accessible FR/EN; aucun secret exposé; états empty/loading/error; tests frontend | MDH-01,02 | En cours : contrat écran/API corrigé (PR #57) ; parcours UX prêts (`ux/`) |
| MDH-05 | P0 | Mapping guidé indicateurs, géographie, CSV/Excel, contrôles de collision | frontend / workflow-reports, data-core, data steward | Import testable synthétique, mapping incomplet signalé, aucune valeur devinée, tests | MDH-02,04 | À faire |
| MDH-06 | P0 | Préflight complet avant export, avec simulation offline | workflow-reports / dhis2-specialist, integration-qa | Valide états, calendrier, UID format, unités, suppressions; avertit si métadonnées live non contrôlées; tests | MDH-02,03 | Partiel (PR #59) : préflight hors ligne + corrections AUD ; contrôles en ligne à faire |
| MDH-07 | P0 | Golden path E2E MDP → lab DHIS2 sur cas synthétiques | integration-qa / workflow-reports, devops-sre | Trace de bout en bout: payload, réponse d'import, réconciliation; date et commit enregistrés | MDH-03,05,06 | Partiel (PR #58) : chemin MDP → labo prouvé (envoi, relecture, rejeu, mise à jour, rétractation, rejets) |
| MDH-08 | P1 | Cockpit des exports et gestion des incidents/reprises | frontend / workflow-reports, ux, devops | États, filtres, détail sans PII, trace et réessai supervisé; tests erreurs | MDH-04,06 | À faire |
| MDH-09 | P1 | Évaluer sécurité, droits, données personnelles, risques réidentification | security-engineer / privacy-officer, reviewer-qa | Threat model, DPIA préparatoire, défauts et validations externes documentés | MDH-02 | Partiel : audit applicatif, modèle de menaces, plan S1–S15 (`securite/`) ; S1 en PR #62 |
| MDH-10 | P1 | Tests de charge sur staging (pas production) | performance-engineer / analytics, devops | p50/p95/p99, taux d'erreur, débit, hypothèses de volume, décision de dimensionnement | MDH-03,07 | À faire |
| MDH-11 | P1 | Documents d'exploitation, formation, transfert, démonstration | documentation-trainer / architecte, delivery-lead | Guide administrateur et support, script de démo synthétique, cas d'exercices; pas de faux PV | MDH-04 à 08 | À faire |
| MDH-12 | P1 | Dossier de readiness et plan pilote | release-manager / reviewer-qa, Saturin | GO/NO-GO signé ou réservé, liste tests, rollback, sécurité, preuves, décisions OIM | MDH-07 à 11 | À faire |
| MDH-13 | P0 | Préparer les questions des ateliers OIM / ministère | business-analyst / data steward, dhis2-specialist | MEETING-PACK: schéma des flux, décisions à obtenir, hypothèses, planning pilote | MDH-01,02 | En cours : constats du labo et décisions EXT/Q-BA à consolider |
| MDH-14 | P0 | Sécuriser le circuit de revue avant toute fusion | delivery-lead / release-manager, administrateur GitHub + Saturin | Protection main et checks requis configurés et vérifiés par titulaire des droits; pas seulement documentés | Aucune | Bloqué (réglage externe) : ticket #51 |

## Conditions de démarrage

- Pas de mise en production ni d'activation de `liveEnabled` vers un système national.
- Le moteur d'export existant n'est pas à réécrire sans preuve de déficit.
- Tester d'abord les chemins actuels `apps/worker/integrations/src/export/`, `apps/web/features/admin/export/`, `docs/runbooks/dhis2.md`.
- Le programme de transfert `docs/transfert/` est déjà proposé dans la PR #45 : vérifier son statut avant de dupliquer.
- Une PR = idéalement un périmètre testable, non une fusion globale de tous les chantiers.

## Dépendances et passes recommandées

**Passe 1 (parallélisable)** : MDH-01, MDH-02, MDH-03 (après cadrage minimum), MDH-13, MDH-14.
**Passe 2** : MDH-04, MDH-05, MDH-06 sur branches disjointes avec contrats gelés.
**Passe 3** : MDH-07, MDH-08, MDH-09, MDH-10; corrections avant MDH-11 et MDH-12.

Les dates sont volontairement non engagées tant que l'équipe réelle, les ressources du lab et les livrables contractuels détaillés ne sont pas confirmés.
