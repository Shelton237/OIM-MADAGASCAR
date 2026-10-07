# 02 — Points de suivi (`s-fmp`)

Ticket UX-03. Source : `docx/mdp-v2.html`, section `#s-fmp`, JS `FMPS`, `renderFmp`, `tbl`, `lineChart`, `donut`, `split`, `bars`. Exigences : §7 (R-DB-*), R-GEO-2, R-VW-1, R-NF-13. Design system : `00-design-system.md`.
Implémentation : `frontend-dashboards`.

---

## 1. Objectif et rôles

**Objectif.** Fiche détaillée d'un site de suivi des flux (flow monitoring point, FMP : aéroport, gare routière, port, quai) : volumes entrants et sortants, évolution quotidienne, origine, destination, profil des voyageurs et mode de transport, état de collecte et de géocodage. Atteinte depuis la carte (encart, panneau latéral, « Détail des points ») ou la navigation.

| Rôle | Accès |
|---|---|
| Country Analyst | Lecture, filtres, exports |
| HQ Reviewer | Lecture, commentaires sur le site ou le lot (vers 04) |
| Project Manager | Lecture, accès à la configuration du site (vers 06) |
| Administrator | Lecture |

Accès par projet (R-AC-1). La liste des sites dépend du projet et de la zone sélectionnés.

## 2. Arbre des composants

```
FmpPage
├─ DataStateBanner
├─ PageHeader
│  ├─ h1 « Points de suivi des flux » + sous-titre (zone · nombre de points actifs · effectifs terrain)
│  └─ SiteSelector (ChipGroup ; liste déroulante au-delà de 6 sites)
├─ KpiGrid (4 × KpiCard)
├─ Row two-eq
│  ├─ FlowSeriesCard   (LineChart entrées / sorties)
│  └─ SiteDescriptionCard
│      ├─ texte de présentation
│      └─ DescriptionList : formulaire, collecte, dernière soumission, géocodage
├─ Row three
│  ├─ OriginTableCard
│  ├─ DestinationTableCard
│  └─ ProfileCard : Donut direction · SplitBar (femmes/hommes, par tranche d'âge) · BarRow transport
```

Chaque carte est un `WidgetFrame` (menu, horodatage, part provisoire, voir 00 §5.7).

## 3. Données affichées (champ → source API)

Propositions d'API à figer par `backend-analytics` ; tous les appels portent `projectId`, `siteId`, `periodId`, filtre d'état.

| Élément | Champ | Source proposée |
|---|---|---|
| Liste des sites | `id`, `shortName`, `name`, `type` (air, route, mer…), `lon`, `lat`, `adminUnitCode`, `status` | `GET /api/geo/sites?projectId=` (R-GEO-2) |
| Sous-titre | zone (région/district), nombre de sites actifs, enquêteurs, superviseurs | `GET /api/analytics/site-summary` ; effectifs : `enumeratorCount`, `supervisorCount` (métadonnées des soumissions, voir écart 7) |
| KPI Individus observés / jour | `dailyAverageObserved` | `GET /api/analytics/sites/{id}/kpis` |
| KPI Total des entrées | `entriesTotal` | idem |
| KPI Total des sorties | `exitsTotal` | idem |
| KPI Part des entrées | `entriesShare` | idem (calculée côté serveur) |
| Série | `date`, `entries`, `exits` | `GET /api/analytics/series?siteId=` |
| Présentation | `description` (par langue), responsable | fiche du site (administration) |
| Formulaire | `forms[]` (nom, version) | `GET /api/analytics/sites/{id}/meta` |
| Collecte | `collectionSchedule` | fiche du site |
| Dernière soumission | `lastSubmissionAt` | idem |
| Géocodage | `unresolvedLabelCount` | quarantaine (R-GEO-3) |
| Origine | `regionOrDistrict`, `count`, `share` | `GET /api/analytics/sites/{id}/origins` |
| Destination | idem | `.../destinations` |
| Profil | `directionShare`, `femaleShareByAgeBand[]`, `transportModes[{label,share}]` | `.../profile` |
| Pied de widget | `asOf`, `provisionalShare` | toutes les réponses |

Toutes les parts sont calculées côté serveur à partir d'effectifs entiers ; le front n'arrondit pas de manière à fausser un total (méthode du plus grand reste pour obtenir 100 %).

## 4. États

| État | Comportement |
|---|---|
| Chargement | Squelettes ; le sélecteur de sites est actif dès qu'il est chargé ; le changement de site conserve le gabarit (pas de saut). |
| Aucun site | « Aucun point de suivi n'est configuré pour ce projet. » + lien Administration pour les rôles autorisés. |
| Site sans donnée sur la période | KPI à « — », courbe vide avec message, tableaux « Aucun entretien enregistré ». |
| Erreur | Par carte, bouton « Réessayer ». 403 : message d'accès. |
| Provisoire | Bandeau ; tag d'état par carte ; part provisoire en pied. |
| Collecte silencieuse | Si aucune soumission depuis N heures (règle d'alerte, voir 06), la ligne « Dernière soumission » passe en `--warn-ink` (avec icône d'avertissement) avec l'écart (« il y a 49 h »). |
| Géocodage incomplet | Ligne « Géocodage » : « 1 libellé à résoudre » (`--warn-ink`, icône d'avertissement) avec lien vers la correspondance géographique (06) pour les rôles autorisés. |
| Effectif faible | Cellules ou parts sous le plancher d'effectif (défaut 5, configurable) affichées « < 5 » ; mention « Échantillon faible » sous la carte quand n < 30 (R-NF-13). |

## 5. Interactions

- **Sélection du site** : chips (une seule active, `aria-pressed`). Mémorisée dans l'URL (`?site=`) : lien partageable, retour navigateur cohérent. Le site par défaut vient de la navigation depuis la carte (site sélectionné) sinon le premier.
- **Graphique de flux** : survol et focus clavier donnent la valeur par jour (entrées, sorties) ; légende cliquable (masquer une série) ; zone de sélection pour zoomer sur une plage de dates optionnelle. Les dates et la série sont celles du filtre global de période.
- **Tableaux d'origine et destination** : en-têtes triables (nombre, part) ; ligne cliquable : filtre le profil sur cette origine (option, phase suivante) ; export CSV/XLSX (R-DB-5).
- **Drill-to-data (R-DB-5)** : « Voir les données sous-jacentes » ouvre un tiroir listant les enregistrements agrégés par jour pour la sélection, avec exigence de permission explicite pour toute vue pouvant révéler un individu (R-NF-13) ; la vue par défaut reste agrégée.
- **Survol** : ligne de tableau en `--surface-2` ; barres : valeur dans l'infobulle native et dans la colonne de droite.
- **Aucun curseur temporel** dans cet écran (la période est celle du filtre global).
- **Lien vers la carte** : bouton « Voir sur la carte » qui ouvre le tableau de bord, site sélectionné.

## 6. Responsive et accessibilité

**Responsive.**
- ≥ 1366 : KPI 4 colonnes ; courbe + présentation en 2 colonnes ; trois cartes de répartition sur une ligne (≥ 900).
- 900-1365 : idem avec cartes de répartition en 3 colonnes serrées ; courbe à pleine largeur sous 900.
- < 900 : une colonne ; KPI 2 par ligne ; les tableaux gardent leur défilement interne.
- Les chips de sites défilent horizontalement sans retour à la ligne sur mobile, ou deviennent une liste déroulante.

**Accessibilité.**
- Les cinq blocs graphiques ont une alternative textuelle : courbe → `aria-label` résumé (« Entrées, 3 959 sur la période, pic le 16 mars ») + bouton « Afficher en tableau » ; anneau → texte « Entrées 58 %, sorties 42 % » ; barres → déjà textuelles.
- Tableaux : `caption`, `scope="col"`, colonnes numériques alignées à droite.
- Les segments femmes/hommes portent un libellé complet (« Femmes 38 %, hommes 62 % parmi les 30 ans et plus ») ; la couleur n'est jamais seule (le pourcentage est dans le segment, texte `--on-solid`, contraste 4,53 sur `--series-2` et 17,14 sur `--brand-deep`).
- `aria-pressed` sur les chips, regroupés dans un `role="group"` avec libellé « Point de suivi ».
- Statut de géocodage et dernière soumission : mot + puce, pas la puce seule.

## 7. Textes FR / EN (clés i18n)

Espace `fmp`. Les noms de sites, descriptions, formulaires viennent de la base.

| Clé | FR | EN |
|---|---|---|
| `fmp.title` | Points de suivi des flux | Flow monitoring points |
| `fmp.subtitle` | {zone} · {count, plural, one {# point actif} other {# points actifs}} · {enumerators, plural, one {# enquêteur} other {# enquêteurs}}, {supervisors, plural, one {# superviseur} other {# superviseurs}} | {zone} · {count, plural, one {# active point} other {# active points}} · {enumerators, plural, one {# enumerator} other {# enumerators}}, {supervisors, plural, one {# supervisor} other {# supervisors}} |
| `fmp.selector.aria` | Point de suivi | Monitoring point |
| `fmp.kpi.dailyAvg` | Individus observés / jour | Individuals observed / day |
| `fmp.kpi.entries` | Total des entrées | Total entries |
| `fmp.kpi.exits` | Total des sorties | Total exits |
| `fmp.kpi.entriesShare` | Part des entrées | Share of entries |
| `fmp.flow.title` | Flux au point d'entrée — {site} | Flow at entry point — {site} |
| `fmp.flow.entries` | Entrées | Entries |
| `fmp.flow.exits` | Sorties | Exits |
| `fmp.flow.showTable` | Afficher en tableau | Show as table |
| `fmp.flow.summary` | Entrées : {entries} sur la période, sorties : {exits} | Entries: {entries} over the period, exits: {exits} |
| `fmp.about.title` | Présentation du point | About this point |
| `fmp.about.form` | Formulaire | Form |
| `fmp.about.schedule` | Collecte | Collection |
| `fmp.about.lastSubmission` | Dernière soumission | Last submission |
| `fmp.about.lastSubmissionAgo` | il y a {duration} | {duration} ago |
| `fmp.about.geocoding` | Géocodage | Geocoding |
| `fmp.about.geocodingOk` | résolu | resolved |
| `fmp.about.geocodingTodo` | {count, plural, one {# libellé à résoudre} other {# libellés à résoudre}} | {count, plural, one {# label to resolve} other {# labels to resolve}} |
| `fmp.about.seeOnMap` | Voir sur la carte | View on map |
| `fmp.origin.title` | Origine des flux | Flow origin |
| `fmp.origin.col` | Région d'origine | Region of origin |
| `fmp.destination.title` | Destination des flux | Flow destination |
| `fmp.destination.col` | Destination | Destination |
| `fmp.table.count` | Entretiens | Interviews |
| `fmp.table.share` | Part | Share |
| `fmp.profile.title` | Direction, profil, transport | Direction, profile, transport |
| `fmp.profile.womenMen` | Femmes · Hommes | Women · Men |
| `fmp.profile.age30` | Femmes et hommes parmi les 30 ans et plus | Women and men among those aged 30 and over |
| `fmp.profile.age15` | Femmes et hommes parmi les 15 à 30 ans | Women and men among those aged 15 to 30 |
| `fmp.profile.transport` | Transport | Transport |
| `fmp.profile.splitAria` | Femmes {female} %, hommes {male} % | Women {female}%, men {male}% |
| `fmp.empty.noSite` | Aucun point de suivi n'est configuré pour ce projet. | No monitoring point is configured for this project. |
| `fmp.empty.noData` | Aucune donnée pour ce point sur la période. | No data for this point over the period. |
| `fmp.lowSample` | Échantillon faible ({count} entretiens) | Small sample ({count} interviews) |
| `fmp.error` | Impossible de charger ce point de suivi. | Unable to load this monitoring point. |

## 8. Exigences SRS couvertes

| Exigence | Couverture |
|---|---|
| R-DB-2 | Widgets : key figure, time series, bar, donut, data table |
| R-DB-3 | Widgets liés à un indicateur et à un site, filtres de période et de site |
| R-DB-5 | Drill-to-data, CSV, XLSX |
| R-DB-6 | Horodatage et part provisoire par carte |
| R-DB-8 | Responsive |
| R-GEO-2 | Sites = enregistrements distincts, rattachés à une unité administrative |
| R-GEO-3 | Statut de géocodage, lien vers la quarantaine |
| R-VW-1 | Bandeau, état |
| R-NF-13 | Agrégats, plancher d'effectif, vues individuelles soumises à permission |
| R-NF-20 | Séries en continu / pointillé, texte dans les segments |

## 9. Écarts maquette / SRS et recommandations

| # | Maquette | SRS ou constat | Recommandation |
|---|---|---|---|
| 1 | Écran « fixe » avec quatre sites de Mahajanga codés dans le JS (`FMPS`), textes de présentation, collecte « 8 h – 17 h », formulaires « FMR v3 · FMS v3 » en dur. | Aucun questionnaire ni site en dur ; sites = enregistrements (R-GEO-2). | Tout vient de la base : fiche de site éditable en administration (description par langue, horaires de collecte, formulaires liés). |
| 2 | Le SRS ne cite pas d'écran « Points de suivi » propre ; il décrit des widgets et la carte. | §7 ; §8 (clic sur site = panneau). | Conserver l'écran comme **tableau de bord pré-configuré par site** (R-DB-7). Les mêmes widgets doivent être disponibles dans le constructeur (écart 8 de 01). |
| 3 | Colonne « Nombre de flux » dans les tableaux origine et destination : les effectifs (ex. 153 pour l'aéroport) sont sans rapport avec les totaux d'entrées (3 959) ; ils proviennent des entretiens (FMS), non du registre de flux (FMR). | Un libellé inexact trompe sur la source. | Renommer en « Entretiens » et mentionner l'effectif de base (« base : 153 entretiens »). À confirmer avec le client une fois les formulaires reçus (question 4). |
| 4 | Barres femmes/hommes en trois lignes sous une légende unique « Femmes · Hommes » ; les barres âge sont codées avec les mêmes teintes. | Lisibilité, R-NF-20. | Libellé complet par barre (00 §5.10, teintes `--series-2` / `--brand-deep`), teintes corrigées. |
| 5 | Donut direction : pourcentages arrondis indépendamment (risque 99 % ou 101 %). | Cohérence des chiffres. | Arrondi au plus grand reste côté API. |
| 6 | « Dernière soumission : il y a 6 min » identique pour tous les sites ; géocodage « 1 libellé à résoudre » seulement pour Quai Orange. | Données réelles. | Valeur par site, issue de l'ingestion (R-KB-6, R-GEO-3). |
| 7 | « 6 enquêteurs, 1 superviseur » en sous-titre. | Les collecteurs ne sont pas des utilisateurs (§3) ; identité portée par les métadonnées KoBo. | Afficher le nombre d'identités distinctes dans les métadonnées de soumission, sans noms, ou retirer ; décision à prendre avec le client (R-NF-13 : minimisation). |
| 8 | Pas d'export, de drill-to-data, d'horodatage (R-DB-5/6). | Voir 01. | `WidgetFrame`. |
| 9 | Pas de lien retour vers la carte ; sélection non conservée dans l'URL. | Navigation. | `?site=` ; bouton « Voir sur la carte ». |
| 10 | Pas de filtre de période propre ; la période est celle du round. | R-DB-3, R-DB-4. | Filtre global de période. |
| 11 | Pas de plancher d'effectif : Quai Orange n'a que 38 sorties et des tableaux à 1 ou 2 entretiens. | R-NF-13 : éviter la réidentification. | Seuil configurable, « < 5 ». |
| 12 | Terminologie « FMP » (flow monitoring point) non définie à l'écran. | Lisibilité pour un utilisateur nouveau. | Info-bulle (`<abbr>`) « Point de suivi des flux (FMP) » au premier usage. |

## 10. Écarts maquette / charte IOM

| # | Maquette | Charte IOM | Décision |
|---|---|---|---|
| 1 | KPI et chiffres en Source Serif 4. | Noto Sans. | Noto Sans 600 tabulaire (00 §3). |
| 2 | Segments femmes `#4FA3A0` avec texte blanc (2,97). | Bleus de la palette. | `--series-2` `#2478CC` (texte blanc 4,53) et `--brand-deep` (00 §5.10). |
| 3 | Courbes marine / bleu ciel (2,03 pour la série 2). | Bleu 450. | `--brand` continue et `--series-2` pointillée. |
| 4 | Puces vertes « résolu » / ambre « à résoudre ». | Pas de vert. | Sarcelle `--ok-ink` pour « résolu », `--warn-ink` + icône pour « à résoudre ». |
| 5 | Chips en marine pressé. | Boutons en bleu 700. | Chip pressé en `--brand` (10,60). |
