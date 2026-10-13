# Import du référentiel géographique (unités, limites, sites)

Ce guide explique comment charger dans la plateforme les limites administratives officielles de Madagascar (COD-AB : régions, districts, communes avec leurs p-codes) et la liste des sites de suivi, **sans développeur**, depuis l'écran **Administration › Géographie**. Exigences : R-GEO-1, R-GEO-2, R-GEO-4. API : `docs/api/ingestion.md` (« Geographic reference », « Monitoring sites »).

Qui : un **administrateur** (droit `connector:manage`). Un chef de projet voit les onglets « Couverture » et « Sites de suivi » en lecture seule ; l'onglet « Import du référentiel » ne lui est pas proposé et l'API refuse ses écritures.

Toute écriture est journalisée (journal d'audit : `geo.units.import`, `geo.boundaries.import`, `geo.boundaries.append`, `geo.site.create`, `geo.site.update`). Aucune unité ni aucun site n'est jamais supprimé par un import : une unité disparue se retire à la main (statut « retired »).

## 1. Principe

1. Les **unités** (région, district, commune) sont importées d'abord, chacune avec son **code national** : on utilise les **p-codes** de la COD-AB (ex. `MG11` pour une région, `MG1101` pour un district). Chaque district et chaque commune indique le p-code de son parent.
2. Les **limites** (polygones GeoJSON) sont importées ensuite, un fichier par niveau : chaque polygone est rattaché à l'unité **du niveau choisi** qui porte **le même code**. Les sites sont alors rattachés automatiquement à leur unité par point dans polygone.
3. Les **sites de suivi** sont saisis à la main ou importés en CSV.
4. L'onglet **Couverture** montre ce qui manque.

Les p-codes doivent donc être **identiques** dans le fichier des unités et dans le GeoJSON : prenez les deux dans la **même édition** de la COD-AB.

## 2. Obtenir la COD-AB de Madagascar

1. Sur HDX (https://data.humdata.org), rechercher le jeu **« Madagascar - Subnational Administrative Boundaries »** (COD-AB, publié par OCHA avec les autorités nationales).
2. Noter sur la page du jeu la **source**, la **date de publication** (millésime) et la **licence** : elles seront saisies à l'import des limites (R-GEO-4).
3. Télécharger :
   - les **shapefiles** (archive `.zip`) des niveaux 1 (régions), 2 (districts) et 3 (communes) ;
   - si elle est proposée, la **table des p-codes** (classeur `.xlsx`), pratique pour le fichier des unités.

Le niveau 4 (fokontany) n'est pas géré par la plateforme. Vérifiez le nombre de régions de l'édition téléchargée (le découpage a évolué) et qu'il correspond au référentiel attendu par l'OIM.

Les colonnes suivent la convention OCHA : `ADM1_PCODE`, `ADM1_EN` (ou `ADM1_FR`), `ADM2_PCODE`, `ADM2_EN`, `ADM3_PCODE`, `ADM3_EN`… Chaque table de niveau N contient aussi les p-codes des niveaux supérieurs (par exemple `ADM1_PCODE` dans la table des districts), ce qui donne le code du parent.

## 3. Préparer les fichiers

Outil recommandé : **GDAL** (`ogr2ogr`, libre, fourni avec QGIS). Les commandes ci-dessous sont à lancer dans le dossier où l'archive a été décompressée ; remplacer les noms de fichiers par ceux de l'archive.

### 3.1 Limites : shapefile → GeoJSON

Un shapefile (`.shp`, avec ses `.dbf`, `.shx`, `.prj` dans le même dossier) **doit être converti en GeoJSON** avant l'import, en longitude/latitude **EPSG:4326** :

```sh
ogr2ogr -f GeoJSON -t_srs EPSG:4326 regions.geojson   <fichier_adm1>.shp
ogr2ogr -f GeoJSON -t_srs EPSG:4326 districts.geojson <fichier_adm2>.shp
ogr2ogr -f GeoJSON -t_srs EPSG:4326 communes.geojson  <fichier_adm3>.shp
```

- `-t_srs EPSG:4326` est indispensable si la source est projetée (par exemple Laborde, EPSG:29702) : l'écran refuse un fichier dont les coordonnées ne sont pas en degrés.
- Pour alléger un gros fichier : ajouter `-lco COORDINATE_PRECISION=6` (6 décimales, environ 10 cm). Une simplification (`-simplify`) réduit encore la taille mais déforme les contours : à réserver à l'affichage, et à valider avec l'équipe SIG de l'OIM.
- Sans GDAL : QGIS, clic droit sur la couche › Exporter › Sauvegarder les entités sous… › format GeoJSON, SCR EPSG:4326.

### 3.2 Unités : table → CSV

Une ligne par unité. Deux façons :

- depuis la table des p-codes (`.xlsx`) : une feuille par niveau, enregistrée en **« CSV UTF-8 »** (Excel ou LibreOffice) ;
- depuis les shapefiles (attributs seulement) :

```sh
ogr2ogr -f CSV -lco SEPARATOR=SEMICOLON regions.csv   <fichier_adm1>.shp
ogr2ogr -f CSV -lco SEPARATOR=SEMICOLON districts.csv <fichier_adm2>.shp
ogr2ogr -f CSV -lco SEPARATOR=SEMICOLON communes.csv  <fichier_adm3>.shp
```

L'écran lit les séparateurs `;`, `,`, tabulation et `|`, les guillemets, et un fichier Excel non UTF-8 (relu en Windows-1252, avec un avertissement : vérifier les accents dans l'aperçu).

Format libre, les colonnes sont associées à l'écran. Exemple d'un fichier multi-niveaux (codes d'exemple, prendre ceux de la COD-AB) :

```csv
code;nom;niveau;code_parent;autres_noms
MG11;Analamanga;region;;Tana
MG1101;Antananarivo Renivohitra;district;MG11;
MG110101;Antananarivo I;commune;MG1101;
```

- **Niveau** : `region`, `district`, `commune` (ou `Région`, `ADM1`/`ADM2`/`ADM3`, `1`/`2`/`3`, `faritra`/`distrika`/`kaominina`). Sans colonne de niveau (table COD-AB d'un seul niveau), le niveau se choisit à l'écran pour tout le fichier.
- **Code du parent** : obligatoire pour un district (p-code de la région) et une commune (p-code du district). Le parent doit déjà exister ou figurer dans le fichier.
- **Autres noms** : variantes séparées par `|` ou `;` (dans une cellule entre guillemets si le séparateur est `;`). Elles servent à résoudre les libellés KoBo.
- Facultatif : code OIM/DTM, identifiant DHIS2.

Le JSON au format de l'API (`{ "rows": [ { "level", "name", "nationalCode", "parentCode", "aliases" } ] }`) est aussi accepté.

### 3.3 Sites : CSV

Exemple (codes et coordonnées d'exemple) :

```csv
code;nom;type;latitude;longitude;code_unite
MJG-PORT;Port de Mahajanga;point_of_entry;-15,7167;46,3167;
TNR-GARE;Gare routière Ampasampito;flow_monitoring_point;-18,8920;47,5460;MG1101
```

- **Type** : `point_of_entry` (point d'entrée), `flow_monitoring_point` (point de suivi des flux), `health_facility` (formation sanitaire), `other` (autre) ; les libellés français ou anglais sont acceptés ; vide = `other`. Un type inconnu (par exemple « aéroport ») est refusé : choisir `point_of_entry` pour un aéroport, un port ou un poste frontière.
- **Coordonnées** : degrés décimaux WGS 84, virgule ou point. Elles sont obligatoires.
- **Code de l'unité** (facultatif) : p-code de l'unité de rattachement, pour fixer l'unité à la main. Vide : l'unité est trouvée par point dans polygone (après l'import des limites).
- Un code déjà connu **met à jour** le site (seuls les champs qui diffèrent sont envoyés) ; un nouveau code **crée** un site. Les codes sont comparés sans tenir compte de la casse, comme le fait l'ingestion.

## 4. Importer depuis l'écran

Administration › Géographie › onglet **Import du référentiel**.

### 4.1 Unités (dans l'ordre : régions, districts, communes)

1. Choisir le fichier. L'écran affiche le nombre de lignes, le séparateur détecté et un aperçu des 5 premières lignes.
2. Vérifier la **correspondance des colonnes** (présélectionnée d'après les en-têtes) ; pour une table COD-AB : code = `ADMn_PCODE`, nom = `ADMn_EN` (ou `_FR`), code du parent = `ADM(n-1)_PCODE`, niveau choisi pour tout le fichier.
3. Les lignes invalides sont listées avec leur numéro de ligne (nom manquant, niveau inconnu, parent manquant, code en double…) et ne seront pas envoyées.
4. **Vérifier (essai à blanc)** : le serveur applique les lignes dans une transaction puis l'annule. Il affiche ce que l'import ferait : créées, mises à jour, inchangées, ignorées, et les lignes refusées (par exemple un parent introuvable).
5. **Importer N lignes** (actif seulement après un essai à blanc sur la sélection courante). Les lignes partent par lots de 2 000, parents d'abord, avec une barre de progression. Le résultat final reprend les compteurs.

Un fichier de plus de 20 000 lignes est refusé : le découper (un fichier par niveau suffit pour Madagascar). Relancer un import est **sans risque** : les unités existantes sont reconnues (niveau et code, sinon nom et parent) et mises à jour, jamais dupliquées ; une ligne identique compte comme « inchangée ».

### 4.2 Limites (un fichier GeoJSON par niveau)

1. Choisir le fichier GeoJSON (jusqu'à 200 Mo). L'écran indique le nombre d'entités, celles ignorées (sans géométrie, ou non polygonales) et refuse un fichier projeté.
2. Vérifier la **propriété du code** (présélection : le p-code le plus détaillé, par exemple `ADM2_PCODE`) et le **niveau** (déduit du p-code).
3. Lire la comparaison avec le référentiel : codes reconnus, codes inconnus (ignorés), unités du niveau sans limite dans ce fichier, entités sans code. Les entités qui partagent un code (îles) sont réunies en un multipolygone. Si aucun code n'est reconnu, l'envoi est bloqué : vérifier la propriété, le niveau, ou importer d'abord les unités.
4. Saisir **nom du jeu**, **source** (ex. « OCHA COD-AB (HDX) »), **millésime** et **licence** relevés sur HDX.
5. **Importer les limites**. Les gros fichiers partent en plusieurs requêtes (au plus 5 000 entités et environ 8 Mo chacune) dans un même jeu de limites. Résultat : unités rattachées, codes sans unité, sites dont l'unité a changé.

« En faire le jeu de limites courant » : un seul jeu est « courant » par pays, c'est la source et le millésime affichés. Les polygones restent attachés à leurs unités quel que soit ce choix ; importer les trois niveaux de la même édition avec la case cochée laisse comme courant le dernier importé.

Si l'envoi s'arrête en cours de route (réseau, session expirée), les parties envoyées sont enregistrées : relancer l'import complet du fichier.

### 4.3 Sites

Onglet **Sites de suivi** : liste avec recherche, **Ajouter un site** et **Modifier** (code non modifiable ; nom, type, coordonnées, unité de rattachement, codes OIM et DHIS2, actif). Laisser l'unité vide pour un rattachement automatique par point dans polygone ; choisir une unité dans la liste la fixe à la main ; vider le champ revient à l'automatique.

**Importer des sites (CSV)** : choisir le fichier, vérifier les colonnes (code, nom, latitude, longitude obligatoires), lire « Ce que l'import fera » (à créer, à mettre à jour, inchangés, ignorés avec la raison par ligne), puis **Appliquer**. Les sites sont envoyés un par un ; une ligne refusée par le serveur est signalée sans bloquer les autres.

## 5. Contrôler

Onglet **Couverture** :

- unités par niveau (total, actives), unités actives **sans limite** et **sans code national** ;
- jeu de limites courant (source, millésime) ;
- sites enregistrés, actifs, **sans unité** (hors de toutes les limites, ou limites pas encore importées), **sans coordonnées** (position (0, 0), qui signale une position inconnue).

Après l'import de la COD-AB complète, « Sans limite » devrait être à 0 pour les trois niveaux (sauf unités ajoutées hors COD-AB). Les libellés KoBo non résolus restent dans l'onglet « Lieux non résolus ».

## 6. Problèmes fréquents

| Symptôme | Cause | Action |
|---|---|---|
| « Les coordonnées ne sont pas en degrés » | GeoJSON exporté sans reprojection | Reconvertir avec `-t_srs EPSG:4326` |
| Beaucoup de « codes inconnus » | Unités importées avec d'autres codes, ou d'une autre édition | Réimporter les unités avec les p-codes de la même édition, puis les limites |
| « aucune région de code … » à l'essai à blanc | Parent absent du référentiel et du fichier | Importer d'abord le niveau supérieur, ou corriger la colonne « code du parent » |
| Accents illisibles dans l'aperçu | CSV enregistré dans un autre encodage | Réenregistrer en « CSV UTF-8 » |
| « Guillemet ouvert … jamais fermé » | Guillemet isolé dans une cellule | Corriger la cellule (doubler le guillemet `""` ou le retirer) |
| Site « sans unité » | Point hors des polygones chargés, ou limites non importées | Vérifier les coordonnées (latitude négative à Madagascar), importer les limites, ou fixer l'unité à la main |
| Navigateur lent sur un très gros GeoJSON | Fichier de plusieurs centaines de Mo | Réduire la précision (`-lco COORDINATE_PRECISION=6`) |
