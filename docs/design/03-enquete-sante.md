# 03 - Enquête santé (`s-fms`)

Ticket UX-04. Source : `docx/mdp-v2.html`, section `#s-fms`, JS `FMS`, `YN`, `bars`, `donut`, gestionnaire de chips. Exigences : §7 (R-DB-*), R-VW-1, R-NF-13, R-NF-20, R-KB-2 (schémas dynamiques), principe « aucun questionnaire en dur » (§1.3). Design system : `00-design-system.md`.
Implémentation : `frontend-dashboards`.

---

## 1. Objectif et rôles

**Objectif.** Présenter les résultats agrégés d'une enquête individuelle (Flow Monitoring Survey, approche One Health) : sources d'information, connaissances, raisons du voyage, profil, comportements et facteurs de risque, avec ventilation par point de suivi.

| Rôle | Accès |
|---|---|
| Country Analyst | Lecture, filtres, exports |
| HQ Reviewer | Lecture, commentaires |
| Project Manager | Lecture ; choix des questions affichées (via configuration) |
| Administrator | Lecture |

Le SRS réclame des indicateurs non codés en dur : l'écran est une **vue dynamique** d'un formulaire, pas un écran à questions figées.

## 2. Arbre des composants

```
FmsPage
├─ DataStateBanner
├─ PageHeader
│  ├─ h1 « Enquête individuelle - profil santé » + sous-titre (formulaire · n répondants · approche)
│  └─ SiteFilter (ChipGroup : Tous les points + un chip par site)
├─ QuestionGrid (3 colonnes ≥ 900 px)
│  └─ ChoiceQuestionCard × N  (WidgetFrame ; titre = libellé de la question ; BarRow par modalité)
└─ YesNoSection (Card pleine largeur)
   ├─ en-tête : « Comportements et facteurs de risque » + « part de répondants ayant répondu oui »
   └─ grille auto-fill (min 220 px) de YesNoDonut (un anneau par question oui/non)
```

La grille est **générée à partir de la configuration** : la liste des questions à afficher, leur type (choix unique, choix multiple, oui/non), leur ordre et leurs libellés viennent du schéma KoBo (R-KB-2) et d'une configuration de widget par projet.

## 3. Données affichées (champ → source API)

| Élément | Champ | Source proposée |
|---|---|---|
| Titre de formulaire et effectif | `form.name`, `respondentCount` | `GET /api/analytics/survey/{formId}/summary` |
| Sites du filtre | `sites[]` | `GET /api/geo/sites?projectId=` |
| Carte de question | `questionKey`, `label` (par langue), `type` (`single`, `multiple`, `yesno`), `base` (nombre de répondants à la question) | `GET /api/analytics/survey/{formId}/questions` |
| Modalité | `choiceKey`, `label`, `count`, `share` | idem, `?siteId=` pour la ventilation |
| Oui/non | `yesShare`, `base` | idem |
| Pied | `asOf`, `provisionalShare` | toutes les réponses |

Les parts sont calculées côté serveur sur la **base de la question** (répondants ayant répondu), jamais sur le total des entretiens ; la base est affichée. Les valeurs « Ne sait pas » et « Sans réponse » sont des modalités à part entière, pas retirées.

## 4. États

| État | Comportement |
|---|---|
| Chargement | Squelettes de cartes (6 + 1) ; le filtre de sites est actif dès qu'il est chargé. |
| Aucun formulaire d'enquête mappé | « Aucune enquête n'est associée à ce projet. » + lien vers l'administration pour les rôles autorisés. |
| Pas de réponse sur le filtre choisi | Message dans chaque carte : « Aucune réponse pour ce point sur la période ». |
| Échantillon faible | Par site, si la base est inférieure au plancher (défaut 5, configurable) : valeurs masquées (« < 5 ») et mention ; si la base est comprise entre le plancher et 30 : « Échantillon faible (n = 23) » en ambre. |
| Erreur | Par carte, avec « Réessayer ». |
| Provisoire | Bandeau, tag d'état, part provisoire en pied de chaque carte. |
| Version de formulaire | Si la question n'existe que dans certaines versions (R-KB-4), mention « Question présente dans la version v3 et suivantes » avec la base. |

## 5. Interactions

- **Filtre de site** : chips exclusives ; « Tous les points » par défaut. Le choix filtre **toutes** les cartes et se retrouve dans l'URL (`?site=`). La maquette n'affiche qu'un message (« ventilation par point disponible sur les vraies données ») ; dans le produit, le filtre agit réellement.
- **Survol / focus d'une barre** : surligne la modalité, affiche « {libellé} : {count} répondants ({share} %) » en infobulle, avec le même texte accessible au clavier. Pas d'effet lourd : pas d'animation sous `prefers-reduced-motion`.
- **Clic sur une carte (en-tête)** : menu « … » : voir les données sous-jacentes (agrégées), exporter en CSV et XLSX (R-DB-5), copier le lien.
- **Choix de modalité (option)** : cliquer une modalité l'applique comme filtre global croisé sur les autres cartes (« Parmi les répondants citant les réseaux sociaux… »). Phase suivante, non obligatoire.
- **Bascule d'affichage par carte** : barres ↔ tableau (R-NF-20, accessibilité).
- **Question oui/non** : l'anneau montre la part « oui » ; la valeur est en grand dans l'anneau (pas seulement dans la légende) pour rester lisible.
- **Curseur temporel** : aucun ; le filtre de période global s'applique.

## 6. Responsive et accessibilité

**Responsive.** 3 colonnes ≥ 900 px ; 1 colonne en dessous (grille `three`). Section oui/non : `grid-template-columns: repeat(auto-fill, minmax(220px, 1fr))`, de 1 à 6 colonnes selon la largeur. Les libellés longs passent à la ligne ; les barres gardent une colonne de libellé min. 90 px (38 %). Chips de site : défilement horizontal ou liste déroulante sur mobile.

**Accessibilité.**
- Chaque carte est un `<section aria-labelledby>` avec son titre. Les barres sont une liste (`<ul>`) ou un tableau ; la valeur est du texte, pas seulement la longueur de la barre.
- **Largeur des barres** : dans la maquette la barre est normalisée sur le **maximum** de la série alors que le texte affiche un pourcentage du total ; la barre de la première modalité remplit donc toujours la piste, même à 38 %. Recommandation : la piste représente 0 à 100 % (mode `share`, 00 §5.9), sauf indication.
- **Couleur de l'anneau oui/non** : la maquette colore en vert si > 50 %, en bleu sinon (la palette IOM n'a d'ailleurs pas de vert). Cette convention est trompeuse (la palette IOM n'a pas de vert, et « vert » suggère un bon résultat, or « Chasse, vend ou consomme de la viande sauvage : 30 % » ou « Épisode de toux récent » sont des facteurs de risque), et le seuil 50 % est arbitraire. Recommandation : une seule teinte neutre (`--brand`) pour la part « oui », `--line` pour le reste ; une couleur sémantique seulement si la configuration de la question indique un sens (« plus c'est haut, mieux c'est »).
- Anneaux : `role="img"` + `aria-label` (« Conscient du mécanisme de signalement : oui 46 %, non 54 % »).
- Contrastes : textes `--ink-2`, valeurs `--ink` ; `--ink-3` `#656565` (5,21 sur le fond, 00 §2.5).
- Taille de cible : les chips à 34 px de haut ; boutons « … » à 40 px.

## 7. Textes FR / EN (clés i18n)

Espace `fms`. Les libellés de questions et modalités viennent du schéma KoBo (R-KB-2) avec leurs traductions ; ceux de la maquette ne sont **pas** des clés i18n (« Canal d'information sur le Mpox », « Réseaux sociaux », etc.).

| Clé | FR | EN |
|---|---|---|
| `fms.title` | Enquête individuelle - profil santé | Individual survey - health profile |
| `fms.subtitle` | {form} · {count, plural, one {# répondant} other {# répondants}} · approche One Health | {form} · {count, plural, one {# respondent} other {# respondents}} · One Health approach |
| `fms.filter.aria` | Point de suivi | Monitoring point |
| `fms.filter.all` | Tous les points | All points |
| `fms.card.base` | Base : {count} répondants | Base: {count} respondents |
| `fms.card.showTable` | Afficher en tableau | Show as table |
| `fms.card.showChart` | Afficher en graphique | Show as chart |
| `fms.card.choiceAria` | {label} : {count} répondants ({share} %) | {label}: {count} respondents ({share}%) |
| `fms.card.notAnswered` | Sans réponse | No answer |
| `fms.card.dontKnow` | Ne sait pas | Don't know |
| `fms.card.multiple` | Plusieurs réponses possibles : le total peut dépasser 100 % | Multiple answers possible: total may exceed 100% |
| `fms.card.versionNote` | Question présente depuis la version {version} | Question available since version {version} |
| `fms.yesno.title` | Comportements et facteurs de risque | Behaviours and risk factors |
| `fms.yesno.hint` | Part de répondants ayant répondu « oui » | Share of respondents answering "yes" |
| `fms.yesno.yes` | Oui | Yes |
| `fms.yesno.no` | Non | No |
| `fms.yesno.aria` | {label} : oui {yes} %, non {no} % | {label}: yes {yes}%, no {no}% |
| `fms.lowSample` | Échantillon faible (n = {count}) | Small sample (n = {count}) |
| `fms.suppressed` | Effectif insuffisant pour être affiché | Too few responses to display |
| `fms.empty.noForm` | Aucune enquête n'est associée à ce projet. | No survey is linked to this project. |
| `fms.empty.noResponses` | Aucune réponse pour ce point sur la période. | No responses for this point over the period. |
| `fms.error` | Impossible de charger les résultats de l'enquête. | Unable to load survey results. |

## 8. Exigences SRS couvertes

| Exigence | Couverture |
|---|---|
| R-DB-1, R-DB-3 | Cartes de question = widgets configurables, liés à un indicateur, filtrés par site |
| R-DB-2 | Barres, anneau, tableau |
| R-DB-5, R-DB-6 | Drill-to-data, exports, horodatage, part provisoire |
| R-KB-2, R-KB-4 | Questions et modalités dérivées du schéma, versions de formulaire |
| R-VW-1 | Bandeau et état |
| R-NF-13 | Plancher d'effectif, agrégats |
| R-NF-17, R-NF-18 | Libellés traduits, nombres localisés |
| R-NF-20 | Barres en texte, pas de signification portée par la couleur |

## 9. Écarts maquette / SRS et recommandations

| # | Maquette | SRS ou constat | Recommandation |
|---|---|---|---|
| 1 | Les six questions, leurs modalités et les huit questions oui/non sont **codées en dur** dans le JS (`FMS`, `YN`). | §1.3 : aucun questionnaire, indicateur ou domaine thématique en dur ; R-KB-2 : schéma dynamique. | Génération de la grille depuis le schéma du formulaire mappé et la configuration de widget du projet. Questions et libellés bilingues viennent de KoBo. Liste des questions affichées à définir avec le client (question 9). |
| 2 | Titre « Enquête individuelle - profil santé », « Mpox », « One Health » : texte propre à un projet. | Plateforme générique. | Titre et sous-titre issus de la configuration du projet ; « profil santé » devient le nom du formulaire / de l'écran configuré. L'écran n'est pas spécifique au Mpox (conformité avec le principe de §1.3). |
| 3 | Le filtre de site ne filtre rien (toast indiquant que la ventilation viendra avec les vraies données). | R-DB-3 : filtre par site. | Filtre réel, avec plancher d'effectif. |
| 4 | Barres normalisées sur le maximum, pas sur 100 %. | Exactitude de la représentation. | Mode `share`. |
| 5 | Pas d'indication de la base (nombre de répondants à la question) ni de questions à choix multiples (total > 100 %). Exemple de la maquette : symptômes connus = 101 %. | Lisibilité, exactitude. | Base affichée ; note « plusieurs réponses possibles » ; arrondi cohérent. |
| 6 | Couleur verte pour les parts « oui » supérieures à 50 %. | R-NF-20 ; neutralité de l'information. | Teinte unique (voir §6). |
| 7 | Pas d'horodatage, de part provisoire ni d'export par carte. | R-DB-5, R-DB-6. | `WidgetFrame`. |
| 8 | Échantillons faibles non traités. Ventiler par site réduit les effectifs (Quai Orange : 38 sorties). | R-NF-13 : tout écran capable de révéler un individu est soumis à permission ; minimisation. | Plancher configurable. Les réponses individuelles ne sont jamais affichées ici. |
| 9 | Pas de libellé de version du formulaire. | R-KB-4 : les changements de version ne cassent pas l'historique. | Mention de version quand une question n'existe qu'à partir d'une version. |
| 10 | Pas de période sélectionnable (round figé). | R-DB-3, R-DB-4. | Filtres globaux. |

## 10. Points de coordination

- `backend-ingestion` : schémas dynamiques, libellés multilingues, versions.
- `backend-analytics` : agrégats par question, base, ventilation par site, plancher d'effectif.
- `frontend-dashboards` : composant générique `QuestionCard` piloté par la configuration, aucun libellé en dur.

## 11. Écarts maquette / charte IOM

| # | Maquette | Charte IOM | Décision |
|---|---|---|---|
| 1 | Anneau oui/non vert au-dessus de 50 %. | Aucun vert dans la palette. | Une seule teinte `--brand` (voir §6) ; couleur sémantique seulement si la configuration de la question l'indique, en sarcelle `--ok` / rouge `--danger`. |
| 2 | Barres cobalt `#1F4FD8`. | Bleu `#0033A0`. | `--brand` ; piste `--line-2`. |
| 3 | Titres de cartes en gras sombre. | h3 bleu `#0033A0`. | Titres de cartes en 16 px 600 `--ink` ; titre d'écran h1 `--brand`. |
