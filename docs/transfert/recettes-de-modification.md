# Recettes de modification

Les modifications les plus courantes, avec les fichiers à toucher et la vérification attendue. Chacune suit la méthode en 6 étapes de `CONTRIBUTING.md` et se livre en pull request avec ses tests, sa documentation et son entrée de `CHANGELOG.md`.

Avant de coder, vérifier si le besoin se règle par **configuration** (guide de reprise, §6) : c'est le cas de la plupart des évolutions métier.

## Ajouter ou modifier un indicateur

Configuration, pas de code. `POST /api/analytics/indicators` (ou `PATCH /indicators/:id`), contrat dans `docs/api/analytics.md` ; définitions possibles (`count`, `sum`, `ratio`, `breakdown`, filtres) dans `packages/shared/src/analytics.ts`. Un changement de définition déclenche le recalcul des agrégats dans la minute. Vérifier sur le tableau de bord et la carte, puis dans un rapport.

## Brancher un nouveau formulaire KoBo

Configuration : Administration › Connecteur KoBo, puis Formulaires (découverte ou import XLSForm), correspondance des champs et **champs personnels exclus** (à faire valider par le point focal protection des données de l'OIM). Procédure : `docs/runbooks/kobo-jour-j.md`. Les préréglages de correspondance (FMR, FMS) sont dans `apps/worker/ingestion/src/` ; en ajouter un est une modification de code (tests dans `apps/worker/ingestion/test/`).

## Ajouter ou corriger un texte d'interface

`apps/web/messages/parts/<domaine>.fr.json` **et** `<domaine>.en.json` (ou `apps/web/features/<domaine>/messages/` pour les écrans qui ont leurs propres fichiers), mêmes clés et mêmes variables ICU. `apps/web/features/shell/i18n.test.ts` refuse une clé absente d'une langue. Ne pas commencer une branche ICU par un mot (`=0 {Aucune…}`) : le test compare les premiers mots.

## Ajouter une route d'API

1. Schéma d'entrée zod dans `packages/shared/src/` (partagé avec l'écran).
2. Logique dans le domaine (`apps/worker/<domaine>/src/` ou `packages/db/src/`), testée sur base réelle (`DATABASE_URL_TEST`).
3. Route dans `apps/web/app/api/(<domaine>)/…/route.ts` avec `route()` de `@mdp/db/http` : session, droits (`can()`), validation, `recordAudit` dans la même transaction pour toute écriture sensible. Pas d'alias `@/` dans une route importée par les tests du worker.
4. Contrat dans `docs/api/<domaine>.md`.

## Modifier le schéma de la base

Toujours une **nouvelle** migration, additive, réversible, numérotée à la suite : `.claude/skills/nouvelle-migration/SKILL.md`. Mettre à jour le schéma Drizzle (`packages/db/src/schema-*.ts`). La CI applique toutes les migrations, les annule puis les réapplique.

## Ajouter un écran ou un composant

Composants du socle dans `apps/web/features/shell/ui/`, écrans dans `apps/web/features/<domaine>/`. Couleurs, espacements et polices **uniquement** par les jetons (`apps/web/features/shell/styles/tokens.css`, règle `docs/design-system.md`). Accessibilité : nom accessible sur chaque contrôle, information jamais portée par la seule couleur, focus visible ; la campagne de bout en bout lance axe sur les écrans principaux (`apps/web/e2e/accessibility.spec.ts`).

## Ajouter un connecteur d'export (autre que DHIS2)

Implémenter l'interface `ExportConnector` (`apps/worker/integrations/src/export/connectors/types.ts`) : configuration zod, construction de la charge, envoi, et facultativement retrait des valeurs supprimées ; l'enregistrer dans `registry.ts`. Tester avec un simulateur sur le modèle de `apps/worker/integrations/test/fake-dhis2.ts`. Les appels sortants passent obligatoirement par la garde unique (`createGuardedFetch`).

## Ajouter un modèle de rapport

Configuration : dépôt d'un modèle Word, Excel ou PowerPoint avec ses balises (Rapports › Modèles, catalogue des champs). Procédure et balises : `docs/api/integrations.md` et `docs/runbooks/rapports-programmes.md`.

## Ajouter une variable d'environnement

Schéma dans `packages/shared/src/env.ts` (valeur par défaut sûre), documentation dans `.env.example` et `deploy/.env.example`, passage au conteneur dans `deploy/docker-compose.prod.yml`, rubrique « Exploitation » du `CHANGELOG.md`. Une variable obligatoire doit être posée sur le serveur **avant** la fusion.
