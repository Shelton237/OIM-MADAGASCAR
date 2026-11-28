# 01 - Tableau de bord et carte (`s-dash`)

Ticket UX-02. Source : `docx/mdp-v2.html`, section `#s-dash`, JS `renderKpis`, `drawMap`, `drawInset`, `renderDetail`, `lineChart`, `renderProfileAll`, `draw`. Exigences : §7 (R-DB-1 à R-DB-8), §8 (R-MP-1 à R-MP-9), R-AL-4, R-VW-1, R-NF-6, R-NF-7, R-NF-20.
Implémentation : `frontend-map` (carte, panneau latéral, curseur) et `frontend-dashboards` (KPI, graphiques, qualité, enveloppe de widget). Design system : `00-design-system.md`.

---

## 1. Objectif et rôles

**Objectif.** Écran d'accueil. En moins de trois secondes, l'utilisateur voit l'état des flux surveillés pour le projet et la période choisis, repère une alerte (hausse à Mahajanga) sur la carte, parcourt l'évolution dans le temps et descend du pays vers le district puis le site.

| Rôle (SRS §3) | Accès |
|---|---|
| Country Analyst | Lecture complète des projets affectés ; construit et modifie les tableaux de bord ; voit données reçues et provisoires |
| HQ Reviewer | Lecture de tous les projets, états provisoire et suivants ; commente (vers 04-validation) |
| Project Manager | Lecture de ses projets ; règle les seuils (vers 06-administration) |
| Administrator | Lecture tous projets |
| Enumerator | Aucun accès (pas d'authentification) |

L'accès est filtré par projet côté serveur (R-AC-1, R-NF-11). Un utilisateur sans droit sur un projet ne le voit pas dans le sélecteur.

## 2. Arbre des composants

```
DashboardPage
├─ DataStateBanner                      (00 §5.6)
├─ PageHeader
│  ├─ h1 « Tableau de bord » + sous-titre contextuel (projet · round · zone · date)
│  └─ LayerSelector (ChipGroup)        couches thématiques (R-MP-7)
├─ KpiGrid (6 × KpiCard)               (WidgetFrame)
├─ MainGrid (carte + colonne 360 px)
│  ├─ MapCard
│  │  ├─ En-tête : titre, aide, couches thématiques (R-MP-7), « Vue nationale »
│  │  ├─ Barre de réglages visible : indicateur, niveau, « validées uniquement », particules, tableau
│  │  ├─ SvgMapCanvas (rendu par défaut) | MapCanvas (MapLibre GL, PMTiles)
│  │  │   ├─ Sélecteur de lecture sur la carte : Origines · Destinations · Entrées-Sorties · Alertes · Points actifs
│  │  │   ├─ Contexte géographique     terres voisines, 6 villes principales (fichier statique)
│  │  │   ├─ Choroplèthe               régions / districts (R-MP-2), rampe --map-ramp-1..5
│  │  │   ├─ Arcs origine-destination  GET /map/flows, flèches, échelle fixe, particules (R-MP-3)
│  │  │   ├─ Points d'entrée           forme par type, aire ∝ volume, hub regroupé (R-MP-3)
│  │  │   ├─ Alertes                   halo + contour épais + badge (R-MP-4)
│  │  │   ├─ MapTooltip                carte de survol riche
│  │  │   ├─ Contrôles                 zoom +/-, réinitialiser, plein écran, export PNG
│  │  │   └─ HubInset                  zoom réel sur les points du hub, cliquable
│  │  ├─ MapLegend (bornes de classes, épaisseurs de flux, formes, alerte, hachure « pas de donnée »)
│  │  └─ TimeSlider                    (R-MP-6) : pas et vitesse visibles, histogramme entrées / sorties, marqueurs d'alerte
│  └─ SideColumn
│     ├─ DetailPanel                   (R-MP-5) : national | district | site
│     └─ DataQualityCard
└─ ChartsGrid
   ├─ FlowTimeSeriesCard               (série temporelle entrées / sorties)
   └─ TravellerProfileCard             (anneau + répartitions + transport)
```

Le tableau de bord est, d'après le SRS, **composé par l'utilisateur** à partir d'une bibliothèque de widgets (R-DB-1). La maquette montre la composition par défaut (R-DB-7). La fiche décrit donc cette composition par défaut ; chaque bloc est un widget `WidgetFrame` configurable (voir §10 écarts).

## 3. Données affichées (champ → source API)

Les noms d'API sont des propositions à figer par `backend-analytics` (contrat dans `docs/api/` et zod dans `packages/shared`). Tous les appels lisent des agrégats pré-calculés (R-NF-7) et prennent `projectId`, `periodId` (round), filtres globaux (R-DB-4), `states[]`.

| Élément | Champ | Source proposée |
|---|---|---|
| Sous-titre | projet, round, zone, jour | `GET /api/analytics/context` : `project.name`, `period.label`, `scope.label`, `asOf` |
| KPI Voyageurs observés | `observedTravellers` (cumul au jour courant) | `GET /api/analytics/kpis?day=` |
| KPI Entretiens réalisés | `interviews`, `interviewsFemaleShare` | idem, issu des soumissions FMS (valeur réelle, pas une proportion estimée) |
| KPI Entrées | `entries`, `entriesDeltaPct7d` | idem |
| KPI Sorties | `exits`, `exitsShareOfMovements` | idem |
| KPI Points de suivi actifs | `activeSites`, `siteScopeLabel` | `GET /api/geo/sites?status=active` |
| KPI Alertes ouvertes | `openAlerts`, `criticalAlerts` | `GET /api/analytics/alerts?status=open` |
| Choroplèthe | `unitCode`, `value`, `previousValue`, `class`, `thresholdBreached`, `state` | `GET /api/analytics/map/choropleth?indicator=&level=&day=` + géométries GeoJSON (démo) ou PMTiles |
| Points d'entrée | `siteId`, `lon`, `lat`, `value`, `symbol`, `provisionalShare`, alertes | `GET /api/analytics/map/symbols?indicator=&day=` |
| Arcs origine-destination | `originCode`/`destCode`, `siteId`, `value`, `previousValue`, `suppressed`, `abroad`, `scaleMax` | `GET /api/analytics/map/flows?direction=in\|out&level=&day=&step=` (indicateurs entrées / sorties de `settings.analytics.sitePages`) |
| Légende | bornes de classes, unité, libellé d'indicateur | `choropleth.legend` |
| Curseur | `periods[]` (début, fin, pas), `valueByPeriod`, `alerts[]` (histogramme et marqueurs) | `GET /api/analytics/map/timeline` (indicateur affiché, indicateurs entrées et sorties) |
| Panneau latéral (district / site) | tendance, dernières observations, nombre d'enregistrements, répartition par état, dernière mise à jour | `GET /api/analytics/unit/{code}` / `/site/{id}` |
| Qualité des données | complétude, promptitude < 24 h, doublons détectés, lieux non résolus | `GET /api/analytics/data-quality` (voir écart 9) |
| Série temporelle | `date`, `entries`, `exits` | `GET /api/analytics/series?indicators=entries,exits` |
| Profil | direction (anneau), parts femmes/hommes par tranche d'âge, modes de transport | `GET /api/analytics/profile` |
| Pied de widget | `asOf`, `provisionalShare` | toutes les réponses (R-DB-6) |

Chaque réponse porte `asOf` (horodatage de calcul) et `stateBreakdown` (effectifs par état).

## 4. États

| État | Comportement |
|---|---|
| Chargement | Squelettes KPI à la hauteur définitive, dessinés après 200 ms seulement (pas de clignotement sur une réponse rapide) ; après 8 s, mention « Toujours en cours… la connexion semble lente. » ; carte : fond de mer + indicateur de chargement des tuiles après 300 ms ; les widgets se chargent indépendamment. Une requête de lecture s'arrête au bout de 20 s (erreur « délai dépassé » avec « Réessayer »). Objectif R-NF-6 : < 3 s à 4 Mbit/s, jusqu'à 100 000 soumissions. |
| Hors connexion | Bandeau discret « Hors connexion. Les données affichées peuvent être anciennes… » en tête de page ; les données déjà affichées restent ; actualisation automatique au retour du réseau. |
| Vide (aucune donnée sur la période) | KPI à « - » ; carte affichée sans remplissage ; message « Aucune donnée collectée sur cette période » dans la légende ; curseur désactivé. |
| Vide (pas de projet autorisé) | Écran de remplacement selon le rôle (`shell.empty`) : administrateur d'une instance vide → « Aucun projet n'existe encore… » et bouton « Créer un projet » (ouvre la création dans l'administration) ; autre utilisateur → « Aucun projet ne vous est encore attribué : les données s'afficheront ici dès qu'un administrateur vous aura ajouté à un projet. » |
| Erreur partielle | Chaque widget a sa propre erreur avec « Réessayer ». Une panne des agrégats de carte ne masque pas les KPI. |
| Erreur de tuiles | Carte sans fond mais avec choroplèthe (les géométries de districts sont aussi servies en GeoJSON simplifié de secours) ; avertissement discret. |
| Provisoire | Bandeau en tête, tag d'état dans l'en-tête du panneau latéral, pied « x % provisoires » par widget. Les districts à 100 % provisoire ont un contour `--warn-ink` pointillé fin. Une couche « Validé uniquement » (bascule) permet de voir uniquement les données validées. |
| Alerte | Voir §5, R-MP-4. |
| Périmé | Si la dernière synchronisation KoBo dépasse le seuil configuré, mention en `--warn-ink` dans le sous-titre. |

## 5. Interactions

### 5.1 Carte (R-MP-1 à R-MP-9)

- **Fonds** : MapLibre GL, tuiles vectorielles PMTiles auto-hébergées (R-MP-9), polygones administratifs par niveau (région, district, commune) ; le niveau par défaut est **district** (R-MP-1). Sélecteur de niveau dans la barre d'outils (liste ou segmenté).
- **Choroplèthe (R-MP-2)** : districts colorés selon la valeur de l'indicateur sélectionné, jusqu'à 6 classes (rampe bleue `--c1` à `--c6` de la charte IOM, 6 par défaut ; « pas de donnée » en hachures, jamais une teinte de la rampe ; voir 00 §2.4). Classification configurable par indicateur (quantiles, bornes manuelles) ; la maquette utilise une racine carrée sur le maximum, à ne pas conserver (non reproductible, bornes illisibles). Légende : rampe avec bornes numériques réelles (« 0 · 50 · 200 · 500 · 1 000 »), mention d'unité, case « Pas de donnée ».
- **Cercles proportionnels (R-MP-3)** : un cercle par site de suivi, rayon proportionnel à la **racine** de la valeur (aire proportionnelle), rayon min 5 px, max 28 px, remplissage `--brand` à 25 % et contour `--brand` 1,5 px, avec liseré `--on-solid` 1 px quand le cercle recouvre les classes c5 et c6. Superposés à la choroplèthe. Légende de taille : trois cercles de référence (petit, moyen, grand) avec valeurs. À faible zoom les sites voisins se regroupent en un cercle de grappe (sinon les quatre sites de Mahajanga se recouvrent) ; ils se séparent au zoom ≥ niveau district. Les cercles à part provisoire élevée ont un contour pointillé.
- **Alertes (R-MP-4)** : district ou site en dépassement de seuil rendu distinctement : contour `--danger` 3 px avec liseré blanc extérieur 1,5 px (le rouge seul fait 4,23 sur c1, 3,07 sur c6 et 1,95 sur c3 : le liseré garantit ≥ 3:1) **et** badge (pastille `--warn` à texte `#000D29` avec « ! » et le nombre d'alertes, 9,10) ancré au centroïde. Les alertes critiques ont le badge `--danger` à texte `--on-solid`. Le badge est un élément focalisable et ouvre le panneau latéral sur l'alerte. L'orange n'est pas utilisé comme contour : orange sur c1 donne 1,83.
- **Survol** : infobulle `Nom · valeur unité` (maquette : `tip`). Au focus clavier, même contenu. L'infobulle n'apporte aucune information absente du panneau latéral.
- **Clic / Entrée / Espace** sur un district ou un site : sélection (contour `--brand-deep` plein 2,5 px avec liseré blanc, tirets supprimés ; en thème sombre `--brand`) ; ouverture du panneau latéral ; cadrage doux de la carte. Clic dans le vide : désélection. Le bouton « Vue nationale » (maquette) devient « Réinitialiser la vue » (R-MP-8) et efface sélection et zoom.
- **Contrôles standard (R-MP-8)** : zoom +/- (boutons de 40 px, aussi au clavier `+` / `-`), glisser pour déplacer (flèches au clavier), réinitialiser la vue, plein écran, export PNG de la vue courante (légende et horodatage incrustés, thème clair).
- **Encart** (`inset`, 150 px) : mini-carte du secteur de Mahajanga (4 sites) dans la maquette, cliquable vers Points de suivi. À conserver comme **vue détaillée du site sélectionné** (zoom auto) plutôt que comme dessin statique.
- **Curseur temporel (R-MP-6)** : sous la carte, `input[type=range]` + bouton lecture. Pas configurable : jour, semaine ou mois (liste « Pas »), vitesse de lecture 1×, 2×, 4×. Lecture : de la première période à la dernière à 70 ms par pas dans la maquette ; vitesse réglable. Pause, reprise. Pendant la lecture la carte, les KPI cumulés, le graphique (marqueur) et le panneau se mettent à jour ; la sélection est conservée. Le curseur s'oriente sur la date d'une alerte lorsqu'on clique une alerte dans la cloche (positionnement + toast « Positionné au … »). Clavier : flèches ±1 pas, Pg préc./suiv. ±7 pas, Début/Fin. `aria-valuetext` = date longue (« lundi 16 mars 2026 »). Sous `prefers-reduced-motion`, pas de lecture automatique.
- **Couches thématiques (R-MP-7)** : le sélecteur de couches sert à changer d'**indicateur / thème** (Mpox, VIH, déplacements…) sans quitter l'écran, limité aux projets de l'utilisateur. La maquette utilise à la place des couches de **direction de flux** (« Origine des flux », « Destinations », « Points seuls »). Ces trois options deviennent des indicateurs/vues de la couche, pas le sélecteur de thème (voir écarts 1 et 5).

#### 5.1 bis Carte des flux livrée (oct. 2026)

Implémentation de référence (`apps/web/features/map`, rendu SVG par défaut, sans dépendance lourde ; MapLibre reste disponible). Ce qui précède reste l'intention ; en cas d'écart, ce paragraphe décrit l'existant.

- **Couleurs** : uniquement les jetons `--map-*` de `tokens.css` (clair, sombre explicite, sombre automatique). Rampe séquentielle mono-teinte à 5 classes `--map-ramp-1..5` (L* 86 → 29 en clair, 32 → 87 en sombre, écart ≥ 13 points), sûre pour les daltonismes ; terre, mer, côte, terres voisines, hachure « pas de donnée », flux entrants / sortants, points d'entrée, halo d'alerte, encre et halo des libellés. Les contrastes sont vérifiés par `lib/lib.test.ts` à partir du fichier de jetons.
- **Une seule classification** (quantiles, 5 classes, ou les bornes calculées par le serveur sur toutes les périodes) colore les unités **et** imprime la légende : bornes numériques sous chaque case. Un compte sans enregistrement est « aucun flux » (terre nue) ; une valeur manquante d'un taux, ou une période sans donnée, est hachurée.
- **Sélecteur de lecture sur la carte** (groupe de boutons « Lecture de la carte », `aria-pressed`) : *Origines* (arcs entrants vers les points, indicateur `flow: "in"`), *Destinations* (arcs sortants, indicateur `flow: "out"`), *Entrées-Sorties* (les deux ensemble), *Alertes* (remplissage neutre, seules les unités et points en alerte ressortent), *Points actifs* (points seuls). Le choix est gardé dans l'URL (`?mode=`) par la page ; l'en-tête de page ne double plus ce sélecteur. Sous 600 px il passe au-dessus de la carte.
- **Arcs origine-destination réels** (`GET /map/flows`) : courbes quadratiques, épaisseur sur une **échelle fixe** sur toute la période (`scaleMax`), opacité selon le volume, pointe de flèche à la destination ; entrées en trait plein `--map-flow-in`, sorties en tirets `--map-flow-out` (lisible sans la couleur) ; entrées et sorties d'un même lieu se courbent de part et d'autre. « Autres pays » part d'un point configuré (`settings.analytics.map.abroadUnits`). Les paires sous le seuil de cellule (R-NF-13) ne sont jamais dessinées. Chaque arc est focalisable (Tab), a un nom accessible et une infobulle « Boeny → Mahajanga : 1 234 (12 %) · ▲ +8 % vs semaine précédente » (signe et flèche, jamais la couleur seule) ; Entrée sélectionne l'unité. Particules animées le long des arcs (vitesse ∝ volume), désactivables, coupées sous `prefers-reduced-motion`.
- **Survol d'une région** : ses arcs ressortent, les autres s'estompent ; carte de survol avec la valeur et sa variation, les entrées vers le hub et les sorties depuis le hub avec leur part du total et leur variation, les alertes.
- **Points d'entrée** : forme selon `sitePages.sites[code].symbol` (aéroport triangle, port losange, gare routière carré, autre cercle), aire ∝ volume, regroupés en un symbole de hub (« Mahajanga · 4 points ») tant qu'ils se recouvrent ; activer le hub (clic, Entrée) zoome et sépare les quatre points. L'encart est un vrai zoom calculé depuis les coordonnées et les fichiers de limites (aucune géométrie dessinée à la main) : son titre zoome la carte, chaque point ouvre son détail.
- **Alertes** : halo `--map-alert-halo` + contour épais `--danger` sur les régions et les points en alerte, badge « ! n » conservé.
- **Gestes** : molette (zoom ancré sous le curseur), glisser, double-clic (Maj + double-clic : dézoom), pincement tactile, bouton « Réinitialiser la vue » ; animations de vue coupées sous `prefers-reduced-motion`. Clavier inchangé (un arrêt de tabulation pour la carte, puis les arcs et les points).
- **Contexte** : côte du Mozambique, Comores, Mayotte, La Réunion et les 6 villes principales, depuis `public/geo/demo-context.geojson` (contours simplifiés indicatifs, à remplacer par Natural Earth : `docs/runbooks/carte-contexte.md`) ; dézoomer sous l'échelle 1 les révèle.
- **Curseur** : lecture à 150 ms par période (1×), vitesses 1×/2×/4× et pas jour/semaine/mois en boutons visibles, histogramme des entrées (au-dessus) et sorties (au-dessous) par période dans la piste, triangles aux périodes d'alerte, chiffres de la barre animés (sauf réduction des animations).
- **Panneau d'un point** : sparkline des 30 derniers jours, dernière soumission, statut actif / silencieux (délai `sitePages.silentAfterHours`), le mot portant l'information.
- **Tableau** : vue « Zones et points » (avec colonnes entrées / sorties) et vue « Flux » (origine, destination, sens, valeur, variation), triables.

### 5.2 Panneau latéral (R-MP-5)

Trois contenus selon la sélection, avec le tag d'état à droite de l'en-tête :
1. **National** (aucune sélection) : mouvements du jour, mini-tendance avec curseur, principales régions d'origine/destination (6 premières, barres en pourcentage).
2. **District / région** : indicateur sélectionné, valeur, tendance sur la période (mini-courbe), dernières observations (5 dernières entrées du journal agrégé), nombre d'enregistrements, répartition par état (barre empilée provisoire / en revue / validé / publié, avec effectifs), heure de dernière mise à jour. Flux d'origine et de destination par site en barres.
3. **Site** (anciennement « hub » Mahajanga) : mêmes champs ; bouton « Ouvrir dans Points de suivi » (vers 02).
Le panneau ne doit jamais révéler d'individu (R-NF-13) : agrégats uniquement ; en dessous d'un effectif minimal configurable (par défaut 5), le chiffre est remplacé par « < 5 ».

### 5.3 KPI, filtres, graphiques

- Les KPI suivent le curseur (cumul jusqu'à la date courante), et la sélection (district/site) comme filtre. Un KPI cliquable ouvre les données sous-jacentes (R-DB-5).
- **Filtres globaux (R-DB-4)** : barre de filtres sous l'en-tête (période, unité administrative, site, formulaire) ; un widget peut surcharger (icône de filtre local sur le widget). La maquette n'en a pas.
- Série temporelle : courbe entrées / sorties, curseur vertical `--warn` pointillé à la date courante ; série 1 `--brand` continue, série 2 `--series-2` pointillée, infobulle double série ; clic sur la courbe déplace le curseur temporel.
- Profil : anneau direction, barres femmes/hommes, répartition par transport.
- Cloche d'alertes : clic sur une alerte déplace la carte et le curseur ; bouton « Prendre en compte » (R-AL-5).
- Chaque widget : menu « … » (drill-to-data, CSV, XLSX), pied « Données au … · x % provisoires » (R-DB-5/6).

## 6. Responsive et accessibilité

**Responsive (R-DB-8).**
- ≥ 1366 × 768 : carte en colonne principale, panneau 360 px à droite, KPI sur une ligne (6) à partir de 1180 px.
- 1024-1179 : KPI 3 par ligne ; carte hauteur max `min(72vh, 640px)`.
- Tablette (720-1023) : carte pleine largeur, panneau sous la carte, KPI 3 par ligne.
- < 720 : KPI 2 par ligne, carte pleine largeur (hauteur 60vh), panneau en tiroir bas ouvert à la sélection ; barre basse ; curseur sur toute la largeur, pas de lecture automatique par défaut.
- Défilement des tableaux interne ; pas de défilement horizontal de la page.

**Accessibilité.**
- La carte est un composant interactif complexe. Fournir un **équivalent non cartographique** : bouton « Afficher en tableau » listant districts/sites, valeur, état, alerte, triable ; les mêmes actions (sélection, ouverture du panneau) y sont possibles. Cette vue est aussi le texte alternatif de la carte.
- La carte entière porte `role="application"` seulement si nécessaire ; sinon `role="group"` avec `aria-label`, instructions clavier annoncées (« flèches pour déplacer, + et - pour zoomer »). Les 22 régions ou les districts focalisables de la maquette (`tabindex="0"`) passent en liste d'éléments navigables par flèches (un arrêt de tabulation pour la carte, pas 110).
- Contrastes : voir 00 §2.5. La rampe bleue est monotone en luminosité : écart ≥ 10,8 points L* entre classes voisines en clair, ≥ 10 en sombre ; après simulation des trois daltonismes l'écart reste ≥ 9,2. Les teintes voisines restent des pas de luminosité et non de teinte ; la lecture exacte repose sur la légende chiffrée, la valeur en infobulle et le panneau. Texte posé sur une cellule : couleur calculée pour ≥ 4,5:1. Alertes : badge + contour (non uniquement la couleur).
- Daltonisme et niveaux de gris (R-NF-20) : rampe mono-teinte bleue testée (00 §2.4) ; l'alerte combine contour, liseré blanc et badge « ! » (lisible en niveaux de gris) ; aucune opposition rouge/vert (l'état validé est en sarcelle) ; séries : continu / pointillé avec marqueurs différents.
- Curseur : étiquette de date associée par `aria-label` ; changement de valeur annoncé en `aria-live="polite"` avec la date (pas à chaque pas pendant la lecture).
- Export PNG : texte alternatif / légende inclus.

## 7. Textes FR / EN (clés i18n)

Espace `dash`. Valeurs métier (noms de district, indicateur, projet) viennent de la base, pas des fichiers de messages.

| Clé | FR | EN |
|---|---|---|
| `dash.title` | Tableau de bord | Dashboard |
| `dash.subtitle` | {project} · {round} · {scope} · {date} | {project} · {round} · {scope} · {date} |
| `dash.layers.aria` | Couche thématique | Thematic layer |
| `dash.layers.origin` | Origine des flux | Flow origin |
| `dash.layers.destination` | Destinations | Destinations |
| `dash.layers.sitesOnly` | Points seuls | Sites only |
| `dash.kpi.observed` | Voyageurs observés | Travellers observed |
| `dash.kpi.observedSub` | cumul au {date} | cumulative to {date} |
| `dash.kpi.interviews` | Entretiens réalisés | Interviews completed |
| `dash.kpi.interviewsSub` | {count} femmes · {percent} | {count} women · {percent} |
| `dash.kpi.entries` | Entrées | Entries |
| `dash.kpi.entriesSub` | {delta} sur 7 j | {delta} over 7 d |
| `dash.kpi.exits` | Sorties | Exits |
| `dash.kpi.exitsSub` | {percent} des mouvements | {percent} of movements |
| `dash.kpi.sites` | Points de suivi actifs | Active monitoring points |
| `dash.kpi.alerts` | Alertes ouvertes | Open alerts |
| `dash.kpi.alertsCritical` | {count, plural, one {# critique} other {# critiques}} | {count, plural, one {# critical} other {# critical}} |
| `dash.map.title` | Carte - {country} | Map - {country} |
| `dash.map.hint` | Sélectionnez un district ou un point de suivi | Select a district or a monitoring point |
| `dash.map.aria` | Carte interactive de {country} | Interactive map of {country} |
| `dash.map.level` | Niveau | Level |
| `dash.map.level.region` | Région | Region |
| `dash.map.level.district` | District | District |
| `dash.map.level.commune` | Commune | Commune |
| `dash.map.zoomIn` | Zoom avant | Zoom in |
| `dash.map.zoomOut` | Zoom arrière | Zoom out |
| `dash.map.resetView` | Réinitialiser la vue | Reset view |
| `dash.map.fullscreen` | Plein écran | Full screen |
| `dash.map.exportPng` | Exporter la vue en PNG | Export view as PNG |
| `dash.map.showTable` | Afficher en tableau | Show as table |
| `dash.map.keyboardHelp` | Flèches pour déplacer, + et - pour zoomer, Entrée pour sélectionner | Arrow keys to pan, + and - to zoom, Enter to select |
| `dash.map.validatedOnly` | Données validées uniquement | Validated data only |
| `dash.legend.noData` | Pas de donnée | No data |
| `dash.legend.circles` | Surface du cercle proportionnelle à {indicator} | Circle area proportional to {indicator} |
| `dash.legend.alert` | Seuil dépassé | Threshold exceeded |
| `dash.legend.priority` | Régions prioritaires en pointillé | Priority regions dashed |
| `dash.legend.boundaries` | Limites administratives : {source}, {vintage} | Administrative boundaries: {source}, {vintage} |
| `dash.timeline.play` | Rejouer la période | Replay period |
| `dash.timeline.pause` | Pause | Pause |
| `dash.timeline.step` | Pas | Step |
| `dash.timeline.step.day` / `.week` / `.month` | Jour / Semaine / Mois | Day / Week / Month |
| `dash.timeline.speed` | Vitesse | Speed |
| `dash.timeline.aria` | Période affichée | Displayed period |
| `dash.timeline.dayInfo` | {entries} entrées · {exits} sorties ce jour | {entries} entries · {exits} exits that day |
| `dash.panel.national` | {country} - vue nationale | {country} - national view |
| `dash.panel.movementsOn` | Mouvements le {date} | Movements on {date} |
| `dash.panel.topOrigins` | Principales régions d'origine | Main regions of origin |
| `dash.panel.topDestinations` | Principales destinations | Main destinations |
| `dash.panel.trend` | Tendance | Trend |
| `dash.panel.latest` | Dernières observations | Latest observations |
| `dash.panel.records` | Enregistrements | Records |
| `dash.panel.byState` | Répartition par état | Breakdown by state |
| `dash.panel.lastUpdate` | Dernière mise à jour : {datetime} | Last updated: {datetime} |
| `dash.panel.noFlow` | Aucun flux enregistré pour cette zone sur la période. | No flow recorded for this area during the period. |
| `dash.panel.openSite` | Ouvrir dans Points de suivi | Open in Monitoring points |
| `dash.panel.suppressed` | < {min} | < {min} |
| `dash.quality.title` | Qualité des données | Data quality |
| `dash.quality.completeness` | Complétude | Completeness |
| `dash.quality.timeliness` | Promptitude < 24 h | Timeliness < 24 h |
| `dash.quality.duplicates` | Doublons détectés | Duplicates detected |
| `dash.quality.unresolved` | Lieux non résolus | Unresolved locations |
| `dash.quality.link` | Voir la correspondance géographique | See geographic mapping |
| `dash.series.title` | Flux enregistrés aux points d'entrée | Flows recorded at entry points |
| `dash.series.entries` | Entrées | Entries |
| `dash.series.exits` | Sorties | Exits |
| `dash.profile.title` | Profil des voyageurs | Traveller profile |
| `dash.profile.count` | {count} entretiens | {count} interviews |
| `dash.profile.direction` | Direction des flux | Flow direction |
| `dash.profile.demographics` | Profil démographique | Demographic profile |
| `dash.profile.transport` | Méthodes de transport | Modes of transport |
| `dash.profile.womenMen` | Femmes · Hommes | Women · Men |
| `dash.profile.age30` | Femmes et hommes parmi les 30 ans et plus | Women and men among those aged 30 and over |
| `dash.profile.age15` | Femmes et hommes parmi les 15 à 30 ans | Women and men among those aged 15 to 30 |
| `dash.alert.positioned` | Positionné au {date} | Moved to {date} |
| `shell.empty.noProjectMember` | Aucun projet ne vous est encore attribué : les données s'afficheront ici dès qu'un administrateur vous aura ajouté à un projet. | No project is assigned to you yet: the data will show here as soon as an administrator adds you to a project. |
| `dash.empty.noData` | Aucune donnée collectée sur cette période | No data collected for this period |
| `dash.error.map` | La carte n'a pas pu être chargée. | The map could not be loaded. |
| `dash.stale` | Synchronisation KoBo en retard : dernière réception il y a {hours} h | KoBo sync delayed: last submission {hours} h ago |

## 8. Exigences SRS couvertes

| Exigence | Couverture par cette fiche |
|---|---|
| R-DB-1, R-DB-7 | Composition par défaut en widgets configurables (écart 8) |
| R-DB-2 | Types : KPI, série temporelle, barres, anneau, tableau, carte |
| R-DB-3, R-DB-4 | Filtres globaux et locaux (§5.3) |
| R-DB-5 | Drill-to-data et exports CSV/XLSX par widget |
| R-DB-6 | Horodatage et part provisoire en pied de widget |
| R-DB-8 | Responsive §6 |
| R-MP-1 | Niveaux région / district / commune |
| R-MP-2 | Choroplèthe par district, légende, palette par indicateur |
| R-MP-3 | Cercles proportionnels aux sites |
| R-MP-4 | Rendu des alertes (contour + badge) |
| R-MP-5 | Panneau latéral |
| R-MP-6 | Curseur temporel jour / semaine / mois, lecture |
| R-MP-7 | Sélecteur de couche thématique |
| R-MP-8 | Zoom, déplacement, réinitialisation, plein écran, PNG |
| R-MP-9 | MapLibre + PMTiles auto-hébergés |
| R-AL-4 | Alerte visible sur carte et tableau de bord |
| R-VW-1 | Bandeau et état |
| R-NF-6, R-NF-7 | Agrégats pré-calculés, rendu < 3 s |
| R-NF-13 | Plancher d'effectif et agrégats |
| R-NF-20 | Rampe monotone, doubles codages |

## 9. Écarts maquette / SRS et recommandations

| # | Maquette | SRS | Recommandation |
|---|---|---|---|
| 1 | **Carte de flux origine-destination** : arcs de Bézier épais entre les centroïdes de régions et un point unique « Mahajanga », largeur selon la part ; trois couches « Origine / Destinations / Points seuls ». | §8 : **choroplèthe par district** (R-MP-2) **avec cercles proportionnels aux sites** (R-MP-3) ; aucune exigence de flux. | Remplacer les arcs par la choroplèthe + cercles. Le flux d'origine devient un **indicateur** (« voyageurs venant de ce district ») colorant les districts d'origine, avec les cercles aux sites de destination. Les arcs peuvent être gardés comme couche optionnelle Phase 2 (hors périmètre du SRS) ; leur coût (lisibilité, accessibilité, perf. MapLibre) n'est pas justifié. À soumettre à l'utilisateur. |
| 2 | Géométrie fictive : 22 « régions » générées par diagrammes de Voronoï sur un trait de côte simplifié ; « découpage indicatif ». | R-MP-1 : districts réels ; R-GEO-4 : source et millésime des limites consignés ; question ouverte 15. | Utiliser les vraies géométries (district, région, commune) en PMTiles. La légende affiche source et millésime. Bloqué par la question 15 ; en attendant un jeu de limites provisoire documenté. |
| 3 | Niveau unique (région) sans bascule. | R-MP-1 : district par défaut, région et commune disponibles. | Sélecteur de niveau. |
| 4 | « Hub Mahajanga » : un seul cercle agrège les 4 sites ; encart dessiné à la main. | R-MP-3 : un cercle par site. | Un cercle par site avec regroupement dynamique par zoom ; l'encart devient le zoom sur le site. |
| 5 | Sélecteur de couche = direction du flux. Le sélecteur de projet est inactif (« maquette limitée au Mpox »). | R-MP-7 : changer de couche thématique (Mpox, VIH, déplacements) selon permissions. | Sélecteur de couche thématique réel ; direction du flux = choix d'indicateur. |
| 6 | Alertes uniquement dans la cloche ; la carte ne les montre pas. | R-MP-4, R-AL-4 : rendu visible sur la carte et le tableau de bord. | Badge + contour (§5.1). Le chiffre « Alertes ouvertes : 2 · 1 critique » est en dur. |
| 7 | Pas de zoom, plein écran, PNG ; un bouton « Vue nationale ». | R-MP-8. | Voir §5.1. |
| 8 | Écran fixe, widgets figés. | R-DB-1 : composés par les utilisateurs, enregistrés par projet, partageables ; R-DB-7 : tableau par défaut. | La fiche décrit la composition par défaut. Le constructeur (ajout, retrait, déplacement, partage) est un lot à part, à spécifier (ticket à créer) ; il n'est pas dans la maquette. |
| 9 | Carte « Qualité des données » : complétude, promptitude, doublons, lieux non résolus, avec référence « Plan AQD SIS 2024-2027 » ; chiffres en dur (97,8 %, 91,2 %, 14, 11). | Non demandé en tant que widget. Les lieux non résolus relèvent de la quarantaine (R-GEO-3). | Garder comme widget optionnel alimenté par l'ingestion (comptes de quarantaine et de doublons). Définitions et seuils à confirmer avec le client (question 9, indicateurs). Les valeurs ne doivent pas être calculées dans le front. Incohérence interne : la maquette annonce 11 lieux non résolus alors que le tableau admin en liste 4 et la fiche point de suivi 1. |
| 10 | Pas d'horodatage ni de part provisoire par widget. | R-DB-6. | `WidgetFrame`. |
| 11 | Pas de drill-to-data ni d'export. | R-DB-5. | Menu par widget. |
| 12 | Pas de filtres globaux ni de widget. | R-DB-3, R-DB-4. | Barre de filtres. |
| 13 | Bandeau provisoire lié au rôle ; sous-titre « Surveillance Mpox… Mahajanga » en dur. | R-VW-1 : bandeau selon l'état des données, texte configurable ; design : rien en dur. | Voir 00 §5.6. Libellés issus de la configuration projet. |
| 14 | Curseur : jours seulement (0 à 92), repères codés (02/03 … 02/06). | R-MP-6 : jour/semaine/mois configurable. | Pas configurable, repères calculés. |
| 15 | KPI « Entretiens réalisés » estimé par proportion (`TOT.int × obs / total`) ; « 43 % de femmes » constant ; « 4 points », « 2 alertes » en dur. | Données réelles. | Toutes ces valeurs viennent de l'API. |
| 16 | Panneau latéral sans nombre d'enregistrements, ni répartition par état, ni horodatage. | R-MP-5. | Ajouter. |
| 17 | Aucune distinction « donnée validée » sur la carte. | R-VW-1, R-VW-4. | Bascule « Validé uniquement » ; état dans le panneau. |
| 18 | Lecture animée même si l'utilisateur demande moins d'animation. | R-NF-20 (lisibilité), accessibilité générale. | Désactiver. |
| 19 | Pas de gestion de la dimension pays. | §2.3. | Libellé du pays dans le titre de la carte et dans la coquille. |
| 20 | Lecture « Round » : menu de la barre haute. Le concept de round n'existe pas au SRS. | Dataset = lot par période/projet/site (§5.2). | Définir le round comme période nommée du projet (paramètre de configuration). À confirmer avec `backend-core` et le scrum-master ; question à poser au client si les rounds ont des règles propres. |

## 10. Points de coordination

- `backend-analytics` : indicateur, classification, seuils par site et par district (R-AL-3), alertes avec acquittement, `asOf`, `stateBreakdown`.
- `backend-ingestion` : source et millésime des limites (R-GEO-4), tuiles PMTiles par niveau.
- `frontend-map` : MapLibre, styles clair et sombre générés à partir des tokens (00 §2.4 et §8), accessibilité de la carte (§6).
- `frontend-dashboards` : constructeur de widgets (écart 8), `WidgetFrame`.

## 11. Écarts maquette / charte IOM

| # | Maquette | Charte IOM | Décision |
|---|---|---|---|
| 1 | Rampe `#D5DFF4` → `#1F4FD8` (5 classes) ; pas adjacents peu distincts ; « pas de donnée » = teinte `--c0`. | Bleus de la palette. | Rampe 6 classes de la palette (00 §2.4), ΔL* ≥ 10,8 (clair), testée en niveaux de gris et en trois types de daltonisme ; hachures pour « pas de donnée ». |
| 2 | Hub et arcs en cobalt / ambre. | Bleu `#0033A0`, orange 500. | Cercles `--brand` ; l'orange sert aux alertes et au provisoire seulement (badge à texte foncé). |
| 3 | Contour de région prioritaire marine pointillé ; sélection ambre. | - | Prioritaire : `--brand-deep` pointillé ; sélection : `--brand-deep` plein avec liseré blanc (l'orange sur c1 donne 1,83). |
| 4 | Fond de mer `#E4ECF5`, très proche de la classe c1. | - | Mer `#E3F0F8` (dérivée, teinte plus cyan) + côte `#3B689A` + limites blanches ; sombre : mer `#00123A`. |
| 5 | Bandeau provisoire en ambre sur fond ambre pâle (3,35 pour le texte). | Orange 500. | Fond `#FFF1DC`, liseré `#FA9D27`, texte `--ink` 8,75 et mot-clé `--warn-ink` 6,11, icône triangle (00 §5.6, §7). |
| 6 | Pastille de compteur rouge sur la cloche (barre blanche). | Barre bleue. | Pastille orange à texte `#000D29` avec liseré blanc (00 §5.2). |
| 7 | Deltas verts / rouges. | Pas de vert. | Sarcelle / rouge avec signe et flèche ; sens favorable configurable. |
| 8 | Anneau, barres, KPI en Source Serif / cobalt. | Noto Sans, bleu `#0033A0`. | Voir 00 §3 et §5. |
| 9 | Logo « MDP » dessiné. | Logo IOM. | En-tête bleue + logo blanc (00 §6) ; export PNG de la carte : logo bleu sur fond clair. |

## Round en contexte (25 nov. 2026)

Un round est une période nommée du projet (`projects.settings.rounds` : `id`, `label`, `from`, `to`, `status`). Le round choisi dans la barre haute **filtre** les écrans de chiffres ; il n'est pas seulement affiché.

| Sélection | Effet | Ce que l'écran dit |
|---|---|---|
| Un round daté | Tableau de bord, carte, Points de suivi et Enquête santé n'interrogent que les jours du round. La période d'un bloc est son intersection avec le round ; un bloc entièrement hors du round prend le round (son dernier jour pour un chiffre « du jour »). | « Round 2 : 1 février - 28 février 2026. Les chiffres de cet écran sont limités à ce round. » |
| Tous les rounds | Aucun filtre de round : la période de l'écran (ou du tableau de bord) s'applique. | « Tous les rounds : aucun filtre de round, la période de l'écran s'applique. » |
| Un round sans dates | Aucun filtre possible. | Avertissement : le round n'a pas de dates, il ne filtre rien. |

Rapports : un rapport porte sur un round précis. Avec plusieurs rounds et aucun round en contexte, l'écran demande le choix et ne crée rien ; il ne prend jamais le premier de la liste.

Code : `features/dashboards/lib/filters.ts` (`roundScope`, `scopePeriod`, cinquième argument de `buildSpec`), `features/dashboards/ui/RoundScopeNote.tsx`, `features/map/MapPanel.tsx` (`window`, `clampTimeline`). Le filtre est appliqué par les dates envoyées aux API existantes : aucun changement d'API ni de base. Limite connue : l'écran Validation liste les lots du projet, pas ceux d'un round (circuit de validation inchangé dans cette mission).


## Tableau de bord par défaut en vue de synthèse (25 nov. 2026)

Référence : `docs/design/maquettes-20261125/02-tableau-de-bord.webp`, décision de la direction du 25 nov. 2026 (option « coller à la maquette et déplacer le reste »).

**Ce qui change.** Seule la *lecture* du tableau de bord par défaut change (`pages/ReferenceLayout.tsx`). Il montre : les chiffres clés essentiels (observés, points de suivi actifs, entretiens, alertes ouvertes, ou les quatre premiers chiffres clés d'un projet dont les indicateurs portent d'autres codes : `lib/arrange.ts`, `essentialStrip`), une carte de synthèse interactive à côté de la tendance des flux, les répartitions (sens des flux, transport), l'activité récente pour qui peut lire le journal d'audit, et des liens vers les vues détaillées.

**Où sont les blocs déplacés.** Ils lisent la même composition, les mêmes indicateurs et les mêmes filtres (`pages/DefaultBlocks.tsx`) :

| Bloc | Avant | Maintenant |
|---|---|---|
| Entrées, Sorties (chiffres clés) | Tableau de bord | Flux et analyses, section « Origines et profil des voyageurs (projet) » |
| Vue nationale (jour, tendance, régions d'origine) | Tableau de bord, à côté de la carte | Flux et analyses, même section |
| Profil des voyageurs complet (pyramide âge et sexe) | Tableau de bord | Flux et analyses, même section |
| Qualité des données | Tableau de bord | Données |
| Détail d'un point ou d'une zone de la carte | Colonne à côté de la carte | Sous la carte de synthèse quand un élément est choisi ; colonne sur l'écran Carte |

**Ce qui ne change pas.** La composition enregistrée (`dashboards`, `dashboard_widgets`, `projects.settings.analytics.defaultDashboard`) n'est ni lue autrement ni modifiée : aucune migration, aucune écriture. Les tableaux de bord personnalisés gardent la grille ordinaire. L'édition du tableau par défaut montre toujours tous ses widgets. Un projet dont la composition ne contient pas assez de blocs reconnus garde la grille (`isReferenceLayout`). Aucune permission nouvelle : l'activité récente lit l'API du journal d'audit avec `audit:read_all`.

**Retour arrière.** Annuler le commit « Show the default dashboard as a summary » rétablit l'ancienne lecture sans toucher aux données, puisque rien n'est écrit en base.
