# Fiches d'essai des répétitions (décembre 2026)

Neuf questionnaires XLSForm **fictifs**, pour éprouver la plateforme sur notre propre KoboToolbox avant la présentation du 10 décembre : trois projets (Mpox, Ebola, VIH), trois fiches par projet. Ce ne sont pas les questionnaires de l'OIM, qui ne sont pas versés au dépôt.

Chaque projet suit les trois niveaux recommandés dans le rapport d'atelier : un comptage pour tous, une fiche courte pour l'échantillon, une fiche plus complète sur déclencheur.

| Fichier (`id_string`) | Niveau | Questions posées | Reconnu comme |
|---|---|---|---|
| `ads-mpox-registre` | 1. Registre des flux | 18 | registre (FMR) |
| `ads-mpox-tri` | 2. Fiche courte de tri, anonyme | 20 | enquête (FMS) |
| `ads-mpox-approfondie` | 3. Fiche approfondie | 19 | enquête (FMS) |
| `ads-ebola-registre` | 1. Registre des flux | 19 | registre (FMR) |
| `ads-ebola-tri` | 2. Fiche courte de tri, anonyme | 20 | enquête (FMS) |
| `ads-ebola-approfondie` | 3. Fiche approfondie | 19 | enquête (FMS) |
| `ads-vih-registre` | 1. Registre de fréquentation | 18 | registre (FMR) |
| `ads-vih-connaissances` | 2. Fiche courte, anonyme | 13 | enquête (FMS) |
| `ads-vih-activite` | 3. Activité journalière, en totaux | 10 | à configurer à la main |

## Ce qui est repris des questionnaires DTM

Les questions communes portent **les mêmes noms** que dans le registre et l'enquête DTM, pour que la plateforme propose seule la correspondance des champs et que « Créer les indicateurs » fonctionne : `m0641_fmr_fmp_code` (point de suivi, mêmes codes), `m1855_meta_assessment_date`, `m1650_loc_gps_coords`, `type_mouvement`, `m0646_fmr_mode_transport`, les huit compteurs `m2589…m2592_*_enter/leave`, `pays_provenance`, `pays_destination`, `region_provenance`, `region_destination`, `entretien_possible`, `sexe_repondant`, `age_repondant`, `pays_residence`, `pays_prochaine_destination`, `raison_1er_deplacement`, `connais_mpox`, `en_contact_pers_malade`, `source_information_fiable`.

## Ce qui diffère, volontairement

- **Pas de fichier externe** : les régions sont une liste du questionnaire (24 noms), et non la recherche `search('fktliste')` des questionnaires de l'OIM, qui exige un fichier joint. La liste est à rapprocher du référentiel chargé dans la plateforme. Le lieu de l'observation vient du point de suivi.
- **Tranches d'âge du ministère** calculées à partir de l'âge (`tranche_age` : moins de 1 an, 1-4, 5-14, 15-49, 50 et plus).
- **Agents** désignés par un code (`agent_01`…), sans nom.
- **GPS facultatif**, pour pouvoir saisir depuis un ordinateur pendant les essais.
- **Fiches approfondies** : le nom (`nom_repondant`) et le téléphone (`tel_repondant`) sont des champs à exclure dans la plateforme **avant la première soumission**. Importer d'abord le fichier dans la console (Formulaires › Importer un XLSForm) applique le préréglage de l'enquête, qui les exclut ; ajouter `commune_sejour` et `quartier_sejour` à la liste. Saisir des identités inventées (« Essai Rakoto », 000 00 000 00).
- **Projet VIH** : aucune question sur l'état de santé, le statut ou un test. Le troisième niveau est une fiche d'activité en totaux.

## Mise en place

1. Console de la plateforme (serveur d'essai) : importer chaque fichier, vérifier la correspondance proposée et les champs exclus, rattacher au projet.
2. KoboToolbox d'essai : créer un projet par fichier (« Téléverser un XLSForm »), le déployer, brancher le REST Service indiqué par la console.
3. Console : « Découvrir les formulaires ». Le formulaire KoBo dont l'`id_string` est celui du fichier reprend le formulaire importé, avec sa configuration. Si le rapprochement ne se fait pas (KoBo n'a pas gardé l'`id_string`), le signaler et rattacher le formulaire découvert au projet à la main.
4. « Créer les indicateurs » : choisir le registre, et la fiche courte comme enquête (deux fiches du projet répondent à la définition de l'enquête).

## Limites connues

- Les fichiers sont contrôlés par le script qui les produit (noms uniques, listes présentes, références à des questions déjà posées, groupes fermés), **pas par KoboToolbox** : le premier téléversement sert de vérification.
- Le modèle d'indicateurs actuel couvre le registre et l'enquête DTM. Les questions propres à ces fiches (signes sur 21 jours, expositions, connaissances sur le VIH, activité journalière) ne produisent pas encore d'indicateur automatique.

## Régénérer

```bash
python3 -I docs/qa/fiches-essai/build_fiches.py apps/worker/ingestion/test/fixtures/xlsform docs/qa/fiches-essai
```

Les listes communes (points de suivi, pays, moyens de transport, motifs) sont lues dans les questionnaires synthétiques des tests.
