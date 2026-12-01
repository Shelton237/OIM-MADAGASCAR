# Essai d'envoi vers le DHIS2 d'essai

Premier envoi réel de la plateforme vers un **vrai DHIS2**, sur notre serveur d'essai, avec le projet de démonstration (données fictives). Procédure complète et lecture des résultats : `docs/runbooks/dhis2.md`. Ce dossier donne les correspondances prêtes à coller.

Les identifiants de ces fichiers sont ceux des métadonnées synthétiques du laboratoire (`deploy/lab/dhis2/seed/metadata.json`) : **fictifs**, jamais à recopier vers une instance du ministère.

| Fichier | Contenu | Où |
|---|---|---|
| `mappings-labo.json` | 4 indicateurs (`observed`, `entries`, `exits`, `interviews`) vers les éléments de données du laboratoire, valeurs entières | `PUT /api/integrations/export-targets/:id/mappings` |
| `unit-mappings-labo.json` | 36 unités (régions, districts, points de suivi de la démonstration) vers les unités d'organisation du laboratoire, par code | `PUT /api/integrations/export-targets/:id/unit-mappings` |

## Déroulé

1. DHIS2 d'essai : métadonnées du laboratoire importées (`deploy/lab/dhis2/seed/metadata.json`, application Import/Export ou `seed.mjs` lancé sur la machine du DHIS2), compte de service `mdp-lab-import` actif.
2. Console › Administration › Export sortant : créer la cible `dhis2` du projet de démonstration, `instance: laboratory`, `periodType: Monthly`, jeu de données `LAB_DS_FLOWS` (son identifiant est dans `metadata.json`), suppressions distantes désactivées. Saisir le mot de passe du compte de service **dans la console**, jamais ailleurs.
3. Coller les deux correspondances (écran, ou API avec la session de l'administrateur).
4. **Tester la connexion** : la version de DHIS2 doit s'afficher.
5. **Essai à blanc** sur un mois entier de la démonstration (par exemple du 1er au 31 mars 2026). Relever le nombre de valeurs, les exclusions par motif et le préflight.
6. Envoi réel : il exige « Transmission réelle activée », décision de la Direction générale ; l'essai vers notre serveur d'essai, sur données fictives, est demandé par elle (1er décembre 2026). Relever le résumé d'import de DHIS2.
7. **Relire dans DHIS2** deux ou trois valeurs (Saisie de données, jeu « MDP LAB - Flux de mobilité », une unité, le mois) et les comparer à l'essai à blanc.
8. Renvoyer la même période : aucune valeur ne doit être créée une seconde fois.
9. Correction d'une donnée déjà transmise : modifier une fiche d'un lot, revalider, renvoyer la période ; la valeur doit être **mise à jour** dans DHIS2, pas doublée.

## À signaler

- `excluded.unit_not_mapped` supérieur à zéro : les codes des unités du projet ne sont pas ceux du fichier (cas probable si le référentiel COD-AB a remplacé les unités de la démonstration). Donner la liste des codes exclus : le fichier se régénère.
- Toute tâche *Partiel* ou *Échec* : copier le résumé (il ne contient ni secret ni donnée individuelle).

## Ce que cet essai ne prouve pas

Les identifiants, les droits, la version, les verrouillages et les règles de validation de l'instance du ministère ; le réseau réel. Pour les projets alimentés par de vrais questionnaires, les unités d'organisation de leurs points de suivi restent à créer dans le DHIS2 d'essai.
