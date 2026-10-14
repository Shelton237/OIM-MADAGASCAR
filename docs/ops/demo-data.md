# Jeu de données de démonstration

Un projet **fictif** permet d'afficher en production le tableau de bord de la maquette (`docs/design/mockups/dashboard.png`, source `docx/mdp-v2.html`) sans données réelles. **Toutes les données sont synthétiques** : aucune personne, aucune observation, aucun chiffre réel. Le projet porte le marqueur explicite « (démo) » dans son nom et `settings.demo = true` / `settings.synthetic = true`.

## Commandes

| Action | Commande (depuis la racine du dépôt) |
|---|---|
| Créer ou rafraîchir la démo, puis calculer les agrégats | `DEMO_SEED=1 pnpm db:seed-demo` |
| Créer sans calculer (le worker recalcule en moins d'une minute) | `DEMO_SEED=1 pnpm db:seed-demo -- --no-compute` |
| Retirer la démo | `DEMO_SEED=1 pnpm db:seed-demo -- --reset` (ou `DEMO_SEED=1 DEMO_RESET=1 pnpm db:seed-demo`) |

En production, le script s'exécute dans l'image d'outillage (cible `tools` de `deploy/docker/web.Dockerfile`, service `migrate` du Compose), par `devops` uniquement, par exemple : `docker compose -f deploy/docker-compose.prod.yml run --rm -e DEMO_SEED=1 migrate pnpm db:seed-demo`. Il écrit dans la base : sauvegarde préalable recommandée.

Variables :

- `DEMO_SEED=1` : **obligatoire**. Sans elle, le script refuse de s'exécuter (la démo est fictive et ne doit jamais être créée par accident). Contrairement à `db:seed`, il n'est pas bloqué par `NODE_ENV=production`.
- `DATABASE_URL` : connexion directe à PostgreSQL (comme pour `db:migrate`).
- `DEMO_RESET=1` : équivaut à `--reset`.

La commande est idempotente : la relancer converge vers le même état (le tableau de bord par défaut du projet est reconstruit ; l'état d'un lot déjà modifié par un utilisateur est conservé ; les soumissions ne sont réécrites que si leur nombre diffère). Durée : environ 30 s.

## Ce qui est créé

- **Projet** « Surveillance Mpox - points d'entrée (démo) » (code `mpox-demo`), **Round 1** du 2 mars au 2 juin 2026.
- **Formulaires** (`forms`, non rattachés à un projet pour ne jamais être synchronisés avec KoBo) : `demo_fmr` registre des flux (une ligne par voyageur observé), `demo_fms` enquête individuelle (profil, 14 questions de santé), `demo_sup` journal de supervision (ouverture des 4 points, 2 alertes). Schémas versionnés (`vDEMO1`) avec champs et choix.
- **Géographie** : les 22 régions de la maquette, 9 districts (6 de Boeny dont Mahajanga I, Antananarivo Renivohitra, Antsiranana I, Nosy Be), une pseudo-région **« Autres pays »** (sans contour, elle porte les flux de et vers l'étranger), 4 sites à Mahajanga (Aéroport, Parcage Aranta, Port Be, Quai Orange) avec coordonnées. Si une unité du même niveau et du même nom existe déjà (frontières réelles importées), elle est **réutilisée** et non dupliquée.
- **Soumissions synthétiques** : 37 261 enregistrements (34 546 flux, 2 709 entretiens, 6 de supervision) reconstitués à partir des séries journalières de la maquette : voyageurs observés 34 546, entrées 24 006, sorties 10 540, entretiens 2 709 (1 157 femmes), mouvements du 02/06 = 410 (269 entrées, 141 sorties), origine Boeny 55 %, Analamanga 30 %, Diana 7 %, Melaky 3 %, autres régions 3 %, autres pays 2 %, direction 69/31 %, transport 45/35/11/9 %, complétude 97,8 %, promptitude < 24 h 91,2 %, 14 doublons, 11 lieux non résolus (3 libellés en quarantaine).
- **Lots** : 14 lots hebdomadaires (`LOT-MPX-R1-S01` à `S14`) : 8 publiés, 2 validés, 2 en revue, 2 provisoires.
- **Indicateurs** (35, configuration pure) : voyageurs observés, entretiens, entrées, sorties, points actifs, alertes ouvertes, complétude, promptitude, doublons, lieux non résolus, répartitions (origine, destination, direction, sexe, profil sexe et âge, transport, 14 questions de santé).
- **Seuils** (3) : entrées par point +50 % sur 7 jours (critique), entrées nationales +100 % sur 7 jours (critique), pic quotidien par point (avertissement). **2 alertes ouvertes** dont 1 critique (hausse à l'aéroport, pic au Port Be), dérivées des séries synthétiques.
- **Modèles de rapport** (écran Rapports) : « Rapport de surveillance Mpox - démo » (Word) et « Tableaux de surveillance Mpox - démo » (Excel), déposés dans `report_templates` (versions, champs listés) avec la même structure que le téléversement administrateur. Fichiers sources dans `packages/db/scripts/demo/templates/`, régénérables par `pnpm db:demo-templates` (script `apps/worker/integrations/scripts/build-demo-templates.ts`, sortie reproductible). Contenu : bandeau « Données de démonstration, fictives », période, les dix sections narratives de l'écran Rapports (texte et graphiques Word natifs des figures), puis en annexes les chiffres clés, les flux par point de suivi, les régions d'origine (avec un graphique en barres), la direction et le transport (avec un graphique en secteurs), la qualité des données et la zone « Analyse (à rédiger) » laissée à l'humain (Excel : onglets Chiffres clés, Sites, Origines, Direction et transport). Le seed les ajoute sans doublon (un fichier modifié devient la version suivante) ; `--reset` les retire, ainsi que les rapports générés pour le projet (un modèle encore utilisé par un autre projet est seulement désactivé).
- **Rapport narratif** (écran Rapports) : `projects.settings.reports.layout` décrit les dix sections de la capture `docs/design/mockups/rapports.png` (Aperçu, quatre profils de points de suivi, socio-démographique, santé, santé par point : Généré ; Méthodologie et limites : Modèle ; Remerciements : À rédiger). Textes, calculs et figures sont de la configuration (`packages/db/scripts/demo/report-layout.ts`), les valeurs viennent des indicateurs. Le projet porte aussi deux rounds (`settings.rounds`) : Round 1 publié, Round 2 en cours (4 mai au 30 juin 2026, provisoire). La santé par point affiche les mêmes parts partout : les réponses de l'enquête synthétique sont identiques d'un point à l'autre.
- **Tableau de bord par défaut** (18 widgets), également mémorisé dans `projects.settings.analytics.defaultDashboard` : « Réinitialiser » (R-DB-7) restaure cette composition.
- **Carte des flux** : les enregistrements FMR sont localisés au lieu d'origine (entrées) ou de destination (sorties) et portent le point de suivi, d'où les arcs origine-destination de `GET /map/flows` sans donnée ajoutée. Configuration : `settings.analytics.map.abroadUnits` (la pseudo-région « Autres pays », ancrée dans le canal du Mozambique) et `sitePages.sites[code].symbol` (aéroport, gare routière, deux ports). Indicateurs entrées / sorties en 5 classes (rampe `--map-ramp-1..5`).

Particularités : `settings.analytics.evaluateAlerts = false` suspend l'évaluation automatique des seuils du projet (les données s'arrêtent en juin 2026 : une évaluation sur la date du jour résoudrait aussitôt les deux alertes). Les indicateurs « points actifs » et « alertes ouvertes » comptent des lignes du journal `demo_sup` : l'acquittement d'une alerte dans l'interface ne change donc pas cette carte de la démo.

## Rapports Word et Excel de la démo

Les fichiers sont générés par le worker (file `report_runs`, interrogée toutes les 5 s) : le worker doit tourner. Pour retrouver les chiffres de la capture (34 546 voyageurs observés, 2 709 entretiens, 24 006 entrées, 10 540 sorties, 4 points actifs), cocher **Inclure les données provisoires** : seuls 10 lots hebdomadaires sur 14 sont validés ou publiés, la période par défaut (validé et publié) donne des totaux plus faibles. Période de la démo : 2026-03-02 au 2026-06-02. Un rapport qui inclut des données provisoires porte la mention « Données provisoires » (R-RP-8).

## Retirer la démo

`--reset` supprime le projet et tout ce que le script a créé (soumissions, lots, indicateurs, agrégats, seuils, alertes, tableaux de bord, formulaires, sites, unités, libellés en quarantaine ; commentaires des lots de démo compris). Les identifiants des objets créés sont mémorisés dans `settings` (clé `demo_seed`) : **seuls ces objets sont supprimés**, jamais les unités, sites ou formulaires déjà présents. Le journal d'audit est en écriture seule : s'il référence déjà le projet (modifications faites par des utilisateurs), le projet est **archivé et renommé** au lieu d'être supprimé, ses données étant retirées. Les événements `demo.seed` et `demo.reset` sont consignés (sans référence au projet).

## Régions et districts (codes `MG-<NOM EN MAJUSCULES SANS ACCENTS>`)

Régions : MG-DIANA, MG-SAVA, MG-ANALANJIROFO, MG-SOFIA, MG-BOENY, MG-MELAKY, MG-BETSIBOKA, MG-ALAOTRA-MANGORO, MG-ANALAMANGA, MG-ATSINANANA, MG-BONGOLAVA, MG-ITASY, MG-VAKINANKARATRA, MG-MENABE, MG-AMORON-I-MANIA (Amoron'i Mania), MG-VATOVAVY, MG-HAUTE-MATSIATRA, MG-ATSIMO-ATSINANANA, MG-IHOROMBE, MG-ATSIMO-ANDREFANA, MG-ANOSY, MG-ANDROY. Pseudo-région sans contour : MG-AUTRES-PAYS (« Autres pays »).

Districts : MG-MAHAJANGA-I, MG-MAHAJANGA-II, MG-MAROVOAY, MG-MITSINJO, MG-SOALALA, MG-AMBATO-BOENY (région MG-BOENY), MG-ANTANANARIVO-RENIVOHITRA (MG-ANALAMANGA), MG-ANTSIRANANA-I, MG-NOSY-BE (MG-DIANA).

Sites : DEMO-MGJ-AEROPORT, DEMO-MGJ-ARANTA, DEMO-MGJ-PORTBE, DEMO-MGJ-QUAIORANGE (district MG-MAHAJANGA-I).

## Tests

`packages/db/test/demo-dataset.test.ts` (sans base) vérifie les totaux et la validité de la configuration ; `apps/worker/analytics/test/demo.test.ts` (base de test) exécute le script, calcule les agrégats et vérifie, par les services appelés par les routes, les chiffres de la capture, l'idempotence et le retrait.

## Purger les échecs répétés du journal d'ingestion

Quand KoBo n'est pas configuré ou injoignable, d'anciennes versions du rattrapage écrivaient un échec identique chaque minute et le compteur d'échecs consécutifs montait sans fin. Le script idempotent `apps/worker/ingestion/sql/purge-repeated-failures.sql` regroupe ces lignes : pour chaque combinaison (formulaire, source, code d'erreur, message) il garde la ligne la plus récente avec `details.repeatCount` (total des répétitions) et `details.firstAt`, supprime les autres, puis remet à zéro les compteurs d'échecs, l'alerte armée et la dernière erreur du connecteur et des formulaires. Les lignes liées à une soumission (`kobo_uuid`), les succès et les alertes ne sont pas touchés. Le relancer ne change rien.

```
psql "$DATABASE_URL" -f apps/worker/ingestion/sql/purge-repeated-failures.sql
```

Sauvegarde préalable recommandée (la suppression est définitive). Ensuite, la console affiche « Non configuré » tant qu'un vrai jeton n'a pas été validé par « Tester la connexion ». Le rattrapage planifié ignore un connecteur sans jeton réel (vide, `not-configured`), jamais testé avec succès ou refusé (401) ; après un échec réseau il attend 1 min, puis double l'attente jusqu'à 1 h, et une seule alerte part au seuil. Le bouton « Relancer le rattrapage » reste manuel.

## Validation de la démo (réglage de démonstration)

Le seed ajoute des commentaires de relecture fictifs (fils de lot, d'enregistrement et de champ, avec réponses, un fil résolu et des fils ouverts) sur les lots « En revue » et « Provisoire », sans doublon à chaque exécution, retirés par `--reset`. Il écrit aussi une configuration de workflow du projet démo (`workflow_configs`) qui ajoute le rôle administrateur à toutes les transitions, et le validateur siège à « Soumettre au siège », pour que les boutons soient visibles. C'est un réglage de démonstration : les valeurs par défaut du produit gardent la séparation des tâches. Une configuration déjà présente n'est jamais écrasée.
