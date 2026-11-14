# Exercice de reprise à froid

But : prouver qu'une équipe qui n'a jamais travaillé sur MDP peut l'installer, la modifier, la déployer et la restaurer **avec les seuls éléments remis** (audits du 6 nov. 2026, CODE-09). La documentation abondante ne suffit pas : la reprise se mesure.

## Conditions

- Équipe : au moins un développeur extérieur au projet (OIM, prestataire), poste neuf.
- Éléments remis : le dépôt Git, l'inventaire des accès (`inventaire-des-acces.md`) avec les accès d'un **environnement de préproduction** (jamais ceux de la production), une copie de sauvegarde chiffrée de la démonstration et sa clé.
- L'équipe d'origine reste joignable, mais **chaque question posée est consignée** : c'est la mesure principale.

## Étapes et critères de réussite

| # | Étape | Réussite | Temps visé |
|---|---|---|---|
| 1 | Installer un poste (`README.md` §2) | Application locale, comptes de développement, `pnpm test` vert | 1 h |
| 2 | Charger la démonstration et parcourir les écrans | Tableau de bord, carte, validation, rapports avec données synthétiques | 30 min |
| 3 | Lancer la campagne de bout en bout (`pnpm e2e`) | Tous les scénarios réussis | 30 min |
| 4 | Faire une petite évolution métier (par exemple un nouvel indicateur et son texte FR/EN dans un écran) en suivant `CONTRIBUTING.md` | Pull request avec test, documentation et CHANGELOG ; CI verte | 1 jour |
| 5 | Déployer cette évolution en préproduction (`docs/runbooks/deploiement.md`) | Version en ligne, santé `ok` | 2 h |
| 6 | Faire un retour arrière (`deploiement.md`) | Version précédente en ligne, données intactes | 1 h |
| 7 | Restaurer la sauvegarde sur un environnement isolé (`docs/runbooks/reprise-apres-sinistre.md`) | Base restaurée, comptes et lots vérifiés par sondage | 2 h |
| 8 | Figer une version (`docs/runbooks/publier-une-version.md`) sur la préproduction | CHANGELOG daté, numéro cohérent, recette archivée | 1 h |

## Compte rendu

À déposer dans `docs/qa/<date>-reprise-a-froid.md` :

| Étape | Réussie | Temps passé | Questions à l'équipe d'origine | Documents manquants ou faux | Correction faite |
|---|---|---|---|---|---|
| 1 | | | | | |

Chaque document manquant ou faux devient une pull request de correction **avant** la clôture de l'exercice. La reprise est validée quand les étapes 1 à 7 sont réussies avec au plus une question par étape.
