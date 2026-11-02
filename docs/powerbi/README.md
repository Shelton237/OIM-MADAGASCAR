# Modèle de rapport Power BI minimal (flux de données validées)

Ce dossier décrit un rapport Power BI de départ pour les partenaires (ministère, OMS, clusters) alimenté par le flux `GET /api/integrations/feed/{projet}` (ADR-0029, procédure `docs/runbooks/power-bi.md`). Aucun fichier `.pbix` ou `.pbit` n'est versionné : un modèle binaire fiable ne peut pas être produit sans Power BI Desktop, et il se reconstruit en quelques minutes à partir des trois éléments de ce dossier :

| Fichier | Contenu | Usage |
|---|---|---|
| `queries.m` | Requêtes Power Query (langage M) prêtes à coller : une par collection, variante en-tête `Authorization` et variante clé en paramètre | Éditeur Power Query › Nouvelle source › Requête vide › Éditeur avancé |
| `model.json` | Modèle sémantique : tables, colonnes et types, relations, mesures DAX, pages et visuels conseillés | Référence pour construire le modèle (et base d'un script Tabular Editor si l'organisation en dispose) |
| ce `README.md` | Pages, visuels, mesures, règles | Lecture |

## 1. Construire le modèle

1. Dans Power BI Desktop, créer deux **paramètres** (Accueil › Gérer les paramètres) : `FeedUrl` (texte, l'adresse du flux sans collection, par exemple `https://oim-madagascar.carebusinessconsulting.com/api/integrations/feed/FMP-2026`) et `FeedToken` (texte, le jeton `mdpf_…`). Le jeton n'est jamais écrit dans une requête : il ne vit que dans le paramètre et dans les identifiants de la source.
2. Coller les requêtes de `queries.m` (une requête par table : `Indicators`, `Periods`, `Units`, `Sites`, `Aggregates`, `Flows`, `Batches`). Chaque requête lit la collection avec `OData.Feed`, en-tête `Authorization: Bearer`, et force les types de colonnes.
3. Fermer et appliquer. Dans la vue **Modèle**, créer les relations du tableau ci-dessous (toutes 1 → *, filtre dans un seul sens, actives) :

| De (1) | Vers (*) |
|---|---|
| `Indicators[Code]` | `Aggregates[IndicatorCode]` |
| `Periods[Id]` | `Aggregates[PeriodId]` |
| `Units[Code]` | `Aggregates[UnitCode]` |
| `Sites[Code]` | `Aggregates[SiteCode]` |
| `Indicators[Code]` | `Flows[IndicatorCode]` |
| `Periods[Id]` | `Flows[PeriodId]` |
| `Units[Code]` | `Flows[UnitCode]` |
| `Sites[Code]` | `Flows[SiteCode]` |

`Units` a une hiérarchie `Région › District › Commune` à créer à partir de `Level` et `ParentCode` (colonnes calculées `Region`, `District` par `LOOKUPVALUE` sur `ParentCode`, voir `model.json`). `Batches` reste isolée (table de traçabilité consultée dans une page dédiée).

4. Ajouter les mesures (section 3) dans une table de mesures `Mesures`.
5. Marquer `Periods` comme **table de dates** sur `PeriodStart` si des fonctions de temps sont utilisées (le grain mélange jour, semaine et mois : toujours filtrer sur un `Grain` avant).

## 2. Pages et visuels conseillés

| Page | Filtres de page | Visuels |
|---|---|---|
| **Vue d'ensemble** | `Grain = week`, `Level = country`, `Category = *` | Cartes : `Valeur` pour `entries`, `exits`, `observed` (segment `Indicators[Code]`) ; courbe `Valeur` par `Periods[PeriodStart]` avec légende `Indicators[LabelFr]` ; carte `Dernière période` ; segment `Periods[Year]`, `Periods[Month]` |
| **Par district** | `Grain = month`, `Level = district`, `Category = *` | Carte de forme ou carte à bulles (`Units[Name]`, `Valeur`) ; tableau `Units[Name]`, `Valeur`, `Effectif`, `Cellules masquées` ; segment `Indicators[LabelFr]` |
| **Points de suivi** | `Grain = week`, `Level = site`, `Category = *` | Carte (`Sites[Latitude]`, `Sites[Longitude]`, taille `Valeur`) ; matrice `Sites[Name]` × `Periods[Label]` |
| **Profils** (ventilations) | `Grain = month`, `Level = country`, `Category <> *` | Barres empilées `Aggregates[Category]` par `Periods[Label]`, un visuel par indicateur de ventilation (`Kind = breakdown`) ; `Part` en étiquette |
| **Flux** (si le projet expose `Flows`) | `Grain = month` | Barres `Flows[CategoryLabelFr]` par `Flows[Role]` ; tableau origine / destination |
| **Traçabilité** | - | Tableau `Batches` (code, état, période, gelé le, empreinte) ; carte `Lots` ; texte « Source : plateforme MDP, lots validés et publiés uniquement, petits effectifs masqués » |

Chaque page porte en pied : la source (plateforme, lots validés et publiés), la **date de fraîcheur** (`Dernière période`), et la mention que les cellules vides sont des effectifs masqués, non des zéros.

## 3. Mesures DAX de base

```dax
Valeur = SUM ( Aggregates[Value] )

Effectif = SUM ( Aggregates[Records] )

Cellules masquées = CALCULATE ( COUNTROWS ( Aggregates ), Aggregates[Suppressed] = TRUE () )

Dernière période = MAX ( Aggregates[PeriodEnd] )

Lots = CONCATENATEX ( VALUES ( Aggregates[BatchCodes] ), Aggregates[BatchCodes], ", " )

Part =
VAR total =
    CALCULATE ( SUM ( Aggregates[Value] ), Aggregates[Category] = "*" )
RETURN
    DIVIDE ( SUM ( Aggregates[Value] ), total )

Valeur (validé seulement) = CALCULATE ( SUM ( Aggregates[Value] ), Aggregates[State] = "validated" )

Valeur (publié seulement) = CALCULATE ( SUM ( Aggregates[Value] ), Aggregates[State] = "published" )
```

`Valeur` est une somme : correcte pour les comptes (`Kind = count`, `sum`) à l'intérieur d'un grain et d'un niveau. Pour un **ratio** (`Kind = ratio`), afficher `Aggregates[Value]` ligne à ligne (la plateforme l'a déjà divisé) ou le recalculer par `DIVIDE ( SUM ( Value × Denominator ), SUM ( Denominator ) )` sur la seule période voulue, jamais en additionnant des ratios.

## 4. Règles

- Toujours un `Grain` et un `Level` par visuel ; `Category = "*"` pour les totaux.
- `Suppressed = true` : cellule masquée (effectif inférieur au seuil du projet). Afficher vide, ne pas estimer, ne pas déduire par différence.
- Un chiffre différent de celui de la plateforme se résout en faveur de la plateforme (ADR-0029).
- Le jeton est personnel à l'organisation : ne pas le partager dans le fichier `.pbix` (il reste dans un paramètre et dans les identifiants de la source, non exportés).
