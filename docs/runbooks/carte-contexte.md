# Contexte géographique et symboles de la carte des flux

Ce guide explique comment remplacer le **contexte géographique** dessiné autour de Madagascar (côte du Mozambique, Comores, Mayotte, La Réunion, villes principales) par des contours issus de **Natural Earth**, et comment configurer les **formes des points d'entrée** et les **flux vers l'étranger** de la carte. Aucune donnée n'est dans le code : tout est dans un fichier statique et dans la configuration du projet.

Qui : l'**agent de développement** (fichier dans `apps/web/public/geo/`, livré par PR) pour le contexte ; un **administrateur** ou l'agent (configuration du projet, `projects.settings.analytics`) pour les symboles et l'étranger. Décision sur les sources de données : Fabrice (avec l'OIM si la carte est publiée).

## 1. Où est le contexte

- Fichier : `apps/web/public/geo/demo-context.geojson` (WGS84, `[lon, lat]`).
- Il est déclaré par le fichier de métadonnées des limites : `apps/web/public/geo/demo-meta.json`, clé `contextUrl` (et, en production avec PMTiles, `public/geo/meta.json`, même clé). Sans `contextUrl`, la carte s'affiche sans contexte.
- Contenu attendu : une `FeatureCollection` dont chaque entité porte `properties.kind` :
  - `"land"` : polygone ou multipolygone d'une terre voisine (pays, île), `name` facultatif ; dessiné en `--map-land-muted` avec la côte en `--map-coast` ;
  - `"city"` : point d'une ville, `name` obligatoire ; dessiné comme un point et un libellé discrets. Une ville située sous un hub de points de suivi n'est pas répétée.
- `metadata.provisional`, `metadata.source`, `metadata.note` : à renseigner (les tests vérifient la présence de la note et du caractère provisoire tant que le fichier n'est pas définitif).

Le fichier actuel est **indicatif** : contours simplifiés à la main, suffisants à l'échelle de la carte nationale, à remplacer avant toute publication.

## 2. Remplacer par Natural Earth (domaine public)

1. Télécharger sur https://www.naturalearthdata.com :
   - **Admin 0 – Countries** à l'échelle **1:10m** (`ne_10m_admin_0_countries`) pour le Mozambique, les Comores, Mayotte (incluse dans la France selon l'édition, prendre alors **Admin 0 – Map Units** `ne_10m_admin_0_map_units`) et La Réunion ;
   - **Populated Places** 1:10m (`ne_10m_populated_places`) pour les villes.
   Licence : domaine public (aucune attribution obligatoire ; la citer quand même dans `metadata.source`).
2. Avec **mapshaper** (https://mapshaper.org, en ligne ou `npx mapshaper`, licence MPL, outil de préparation seulement, rien n'est livré) :
   ```bash
   mapshaper ne_10m_admin_0_map_units.shp \
     -filter '["MOZ","COM","MYT","REU"].indexOf(ADM0_A3) > -1 || ["Mayotte","Reunion"].indexOf(NAME) > -1' \
     -clip bbox=30,-28,58,-8 \
     -simplify 8% keep-shapes \
     -each 'kind="land", name=NAME_FR || NAME' \
     -filter-fields kind,name \
     -o format=geojson precision=0.001 land.geojson
   mapshaper ne_10m_populated_places.shp \
     -filter 'ADM0_A3 == "MDG" && ["Antananarivo","Toamasina","Mahajanga","Fianarantsoa","Toliara","Antsiranana"].indexOf(NAME) > -1' \
     -each 'kind="city", name=NAME' -filter-fields kind,name \
     -o format=geojson precision=0.0001 cities.geojson
   mapshaper -i land.geojson cities.geojson combine-files -merge-layers force -o format=geojson demo-context.geojson
   ```
   Les noms de villes de Natural Earth peuvent différer (« Toliara » / « Tuléar ») : vérifier le filtre.
3. Ouvrir le résultat, ajouter `metadata` (`provisional: false`, `source: "Natural Earth 1:10m, <édition>, domaine public"`, `vintage`, `note`), garder un fichier < 200 Ko.
4. Remplacer `apps/web/public/geo/demo-context.geojson` (ou le fichier pointé par `contextUrl` en production), lancer `pnpm --filter @mdp/web test features/map` et comparer une capture de la carte (clair et sombre) avec `docs/design/mockups/map.png`.
5. PR avec la capture, entrée `CHANGELOG.md`.

Les villes affichées peuvent aussi être celles du projet : dans ce cas, générer les points depuis la liste des sites ou des chefs-lieux souhaités (même format `kind: "city"`).

## 3. Formes des points d'entrée

La forme d'un point dépend de `projects.settings.analytics.sitePages.sites[<code du site>].symbol` :

| `symbol` | Forme | Légende |
|---|---|---|
| `airport` | triangle | Aéroport |
| `port` | losange | Port |
| `bus`, `road` | carré | Gare routière |
| autre ou absent | cercle | Autre point |

Sans configuration, la forme vient du type du site dans le référentiel (`point_of_entry`, `flow_monitoring_point`, `health_facility` : cercle). La surface du symbole est proportionnelle au volume de la période. Exemple (démonstration) : `packages/db/scripts/demo/config.ts`, `sitePages().sites`.

## 4. Flux vers et depuis l'étranger

Les unités qui représentent « l'étranger » (dans la démonstration, la pseudo-région « Autres pays », code `MG-AUTRES-PAYS`) sont déclarées dans `projects.settings.analytics.map.abroadUnits` :

```json
{ "abroadUnits": [{ "code": "MG-AUTRES-PAYS", "label": { "fr": "Autres pays", "en": "Other countries" }, "anchor": [43.4, -12.9] }] }
```

`anchor` (`[lon, lat]`) est le point d'où partent leurs arcs (sinon le coin nord-ouest du cadre). Contrat : `docs/api/analytics.md`, `GET /map/flows`.

## 5. Vérifier

- `features/map/messages/messages.test.ts` : le fichier de contexte est déclaré, provisoire tant qu'il n'est pas définitif, avec 6 villes.
- `apps/worker/analytics/test/demo.test.ts` : symboles des quatre points de la démonstration et flux « Autres pays ».
