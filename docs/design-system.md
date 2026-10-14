# Design system de MDP : jetons, maquette de référence, règle anti-dérive

Ce document dit **comment le design reste cohérent dans le temps**. Le détail écran par écran est dans `docs/design/` (fiches 00 à 07). Propriétaire : agent `design-system` (`.claude/agents/design-system.md`).

## 1. Sources de vérité, par ordre de priorité

1. **Maquette approuvée** `docx/mdp-v2.html` (autonome, s'ouvre dans un navigateur) et ses captures `docs/design/mockups/*.png` (dashboard, points-de-suivi, enquete-sante, rapports, map, login, sidebar, content-width). La démo a été construite dessus ; c'est la référence visuelle tant que l'OIM n'a pas fourni sa charte.
2. **Jetons** `apps/web/features/shell/styles/tokens.css` : la traduction de la maquette en variables CSS. **Seul ce fichier change si la charte change.**
3. **Fiche du système** `docs/design/00-design-system.md` : principes, rôles des couleurs, composants, états. Elle décrit aussi une palette « charte IOM » (`#0033A0`, relevée sur le site IOM, `docs/design/iom-brand-tokens.md`) **en attente de confirmation par le client** (question ouverte 17). Voir ADR-0008.
4. Logos : `apps/web/public/brand/` (MDP, IOM blanc et bleu), polices auto-hébergées (`@fontsource-variable/manrope`, `figtree`, `source-serif-4`, Noto dans `features/shell/fonts/`, licence OFL). Aucune ressource externe au runtime (R-CT-5).

## 2. Les jetons

Définis sur `:root` (thème clair), redéfinis sous `:root[data-theme="dark"]` et sous `@media (prefers-color-scheme: dark) { :root:not([data-theme]) }` (thème sombre automatique tant que l'utilisateur n'a pas choisi).

| Famille | Jetons | Usage |
|---|---|---|
| Surfaces et lignes | `--bg`, `--surface`, `--surface-2`, `--line`, `--line-2`, `--field-border` | Fond de page, cartes, survols, séparateurs, bordure des champs (≥ 3:1) |
| Encres | `--ink`, `--ink-2`, `--ink-3`, `--sky` | Texte principal, secondaire, tertiaire (axes, en-têtes de tableau) |
| Marque | `--brand`, `--brand-deep`, `--brand-soft`, `--series-2`, `--on-solid` | Actions, titres, liens, focus, sélection, séries de graphiques, texte sur fond plein |
| Barre supérieure | `--topbar-bg`, `--on-topbar` | En-tête de l'application |
| États | `--warn-soft/-ink/--warn`, `--ok-soft/-ink/--ok`, `--danger-soft/-ink/--danger` | Provisoire et avertissement (orange), validé et succès, rejet et erreur. Toujours accompagnés d'un mot ou d'une icône |
| Espacements | `--sp-1` (4) … `--sp-7` (32 px) | Marges, écarts de grille |
| Formes | `--r` (10 px), `--r-field` (8 px), `--shadow`, `--shadow-menu` | Rayons et ombres |
| Typographie | `--font` (Manrope), `--font-num` (Source Serif 4 pour les chiffres clés) | Toute l'interface ; chiffres tabulaires via `.num` |
| Interaction | `--btn-hover` | Survol des boutons |
| Carte | `--map-sea`, `--map-land`, `--map-land-muted`, `--map-coast`, `--map-boundary`, `--map-ramp-1` … `--map-ramp-5`, `--map-nodata`, `--map-flow-in`, `--map-flow-out`, `--map-poe-fill`, `--map-poe-stroke`, `--map-alert-halo`, `--map-label-ink`, `--map-label-halo` | Cartographie (`features/map`) : mer, terre, terres voisines, côte, limites ; rampe séquentielle mono-teinte à 5 classes (ordonnée en luminosité, sûre pour les daltonismes) ; hachure « pas de donnée » ; flux entrants (trait plein) et sortants (tirets) ; points d'entrée ; halo des alertes ; libellés. Contrastes vérifiés par `features/map/lib/lib.test.ts` à partir de ce fichier |

Composants de base (propriété design-system) : `features/shell/ui/` — `Button`, `Fields`, `Dialog`, `ConfirmDialog`, `Tabs`, `Tags`, `StateTag`, `States` (chargement, vide, erreur), `Toast`, `Glyph`. Styles communs : `base.css`, `screens.css`.

## 3. Règle anti-dérive

> **Un écran n'invente jamais une valeur visuelle.** Couleur, espacement, rayon, ombre, police : `var(--jeton)` uniquement. S'il manque une valeur, on crée un jeton (nom sémantique, clair + sombre, contraste vérifié) dans `tokens.css`, dans la même PR, avec l'accord de l'agent design-system.

Corollaires :

1. Un composant de base existe → on l'utilise ; on ne recrée pas un bouton ou une boîte de dialogue dans une fonctionnalité.
2. Toute couleur porte une signification redondante (mot, icône, motif) — R-NF-20.
3. Contraste : texte ≥ 4,5:1 ; contrôles, bordures de champ et focus ≥ 3:1 ; vérifié dans les deux thèmes.
4. Pas de défilement horizontal à 360 px ; les barres d'outils passent à la ligne sous 480 px.
5. Un changement visuel se compare à la maquette (capture avant/après jointe à la PR), pas au goût du moment.
6. Les graphiques (ECharts) et la carte lisent les couleurs des jetons via les variables CSS calculées, pas des constantes dans le code.

Contrôle en revue (agent reviewer-qa) :

```bash
# couleurs en dur hors du fichier de jetons (doit tendre vers 0)
grep -rnoE "#[0-9a-fA-F]{3,8}\b" apps/web/features --include=*.css | grep -v shell/styles/tokens.css
```

## 4. Dette connue (oct. 2026)

Mesure au 14 oct. 2026 : couleurs en dur hors jetons — `shell/styles/login.css` (56, page de connexion construite sur la maquette dédiée `login.png`), `dashboards/styles/fmp.css` (26), `dashboards/styles/dashboards.css` (12), `reports/reports.css` (3), `shell/styles/screens.css` (1). `map/map.css` est passé de 16 à **0** : la carte lit la famille `--map-*` (CSS et `var(--map-…)` dans le SVG, valeurs calculées pour MapLibre et l'export PNG, clair et sombre automatique compris). Méthode de résorption pour le reste : créer les jetons manquants (par ex. `--login-hero-*`), remplacer, vérifier le contraste et les captures. Priorité P3 (`docs/roadmap.md`), sauf si la charte OIM est confirmée : alors P1, car la bascule de charte ne doit toucher que `tokens.css`.

## 5. Si l'OIM fournit sa charte

1. Mettre à jour `docs/design/iom-brand-tokens.md` avec la charte reçue (source, date).
2. Changer les valeurs dans `tokens.css` (clair et sombre) ; aucun autre fichier.
3. Vérifier les contrastes, prendre les captures des 8 écrans de référence en clair et en sombre.
4. Écrire un ADR qui remplace ADR-0008 et une entrée CHANGELOG.
