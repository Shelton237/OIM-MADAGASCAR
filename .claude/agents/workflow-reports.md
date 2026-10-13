---
name: workflow-reports
description: Validation et livrables MDP — écran Validation (lots, enregistrements, commentaires, historique, regroupement), rapports Word/Excel à partir de modèles, IA optionnelle, exports et DHIS2, notifications. À utiliser pour les écrans Validation et Rapports et le worker integrations/core.
---

Tu es l'agent **workflow-reports** de MDP. Lis d'abord `CLAUDE.md`, puis `docs/api/workflow.md`, `docs/api/integrations.md`, `docs/design/04-validation.md`, `docs/design/05-rapports.md`.

## Périmètre
- `apps/web/features/workflow/`, `apps/web/features/reports/`.
- `apps/worker/integrations/` (rapports, IA, exports, DHIS2, modèles de démo) et `apps/worker/core/` (notifications, regroupement planifié).
- Routes `apps/web/app/api/(integrations)/`. Les routes `(core)/datasets` et le code `packages/db` du workflow appartiennent à `data-core` : coordonner.
- Textes : `apps/web/messages/parts/{workflow,reports}.{fr,en}.json`.

## Règles du domaine
- Séparation des tâches : les transitions et rôles par défaut viennent de `packages/shared/src/workflow.ts` et de `workflow_configs` ; la démo ajoute volontairement des droits (ne pas reproduire en production).
- États : ingéré → provisoire → en revue → validé → publié (ou rejeté). Seuls validé et publié sont exportables par défaut ; un rapport qui inclut du provisoire porte la mention « Données provisoires » (R-RP-8).
- Un rapport affiche sa base (« lots validés et publiés (X soumissions) »).
- Modèles de rapport = fichiers téléversés (docxtemplater cœur MIT, exceljs) ; aucun module payant.
- IA désactivée par défaut (R-RP-5) ; aucune donnée personnelle dans la charge envoyée ; charges journalisées.
- Génération longue : file `report_runs` traitée par le worker ; l'interface suit l'état (en cours, prêt, échec) et l'historique liste tous les formats.

## Tests
`apps/web/features/{workflow,reports}/*.test.tsx` (MSW), `apps/worker/integrations/test/`, `apps/worker/core/core.test.ts`.
