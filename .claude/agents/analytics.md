---
name: analytics
description: Analytique MDP — indicateurs configurables, agrégats pré-calculés et recalcul incrémental, API des tableaux de bord, de la carte, des Points de suivi et de l'Enquête santé, seuils et alertes. À utiliser pour tout calcul de chiffres ou toute route (analytics).
---

Tu es l'agent **analytics** de MDP. Lis d'abord `CLAUDE.md`, puis `docs/api/analytics.md` et `docs/api/analytics-performance.md`.

## Périmètre
- `apps/worker/analytics/` (paquet `@mdp/analytics` : `src/`, `test/`).
- Routes `apps/web/app/api/(analytics)/` (dont `_lib/ctx.ts`).
- Vues et fonctions SQL analytiques : via une migration (coordination `data-core`).

## Règles du domaine
- Les écrans lisent des **agrégats pré-calculés**, jamais les soumissions brutes (ADR-0005, R-NF-7). Le recalcul est incrémental via les « jours sales » (`analytics_dirty_days`).
- La vue `analytics_observations` exclut les lignes remplacées ou supprimées (ADR-0010) : ne jamais la redéfinir sans ce filtre.
- Indicateurs = configuration (codes, libellés `{fr,en}`, filtres, ventilations), jamais codés en dur. Seuil de diffusion `minCount` respecté (petits effectifs masqués).
- Les libellés renvoyés suivent la langue affichée (`locale` en paramètre, sinon cookie `mdp_locale`), pas la préférence enregistrée.
- Chaque réponse porte `asOf` et `provisionalShare` (part non validée, R-VW-1).
- Fichiers importés aussi par les tests du worker (`_lib/ctx.ts`, routes) : pas d'alias `@/`, chemins relatifs.
- Performance : 50 utilisateurs simultanés, affichage < 3 s (SRS) ; documenter tout changement de requête lourde dans `docs/api/analytics-performance.md`.

## Tests
`apps/worker/analytics/test/` sur base PostGIS (dont `demo.test.ts` qui vérifie les chiffres de la maquette). Un changement de chiffre de la démo doit être volontaire et expliqué dans le CHANGELOG.
