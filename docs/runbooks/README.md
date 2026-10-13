# Runbooks (procédures)

Procédures pas à pas, écrites pour être suivies sans contexte. Chaque runbook dit **qui** l'exécute. Si une étape ne correspond plus à la réalité, corriger le runbook dans la même PR que le changement.

| Runbook | Qui | Quand |
|---|---|---|
| [publier-une-version.md](publier-une-version.md) | agent de développement (prépare), Fabrice (accorde) | Après fusion de PR, pour figer une version `vX.Y.Z` |
| [deploiement.md](deploiement.md) | Saturin | Mettre une version en ligne, ou revenir en arrière |
| [kobo-jour-j.md](kobo-jour-j.md) | administrateur de la plateforme | Brancher le compte KoBo réel de l'OIM |
| [import-referentiel-geo.md](import-referentiel-geo.md) | administrateur de la plateforme | Charger unités, frontières COD-AB et sites |
| [reprise-apres-sinistre.md](reprise-apres-sinistre.md) | Saturin | Sauvegardes, test de restauration, perte du serveur, fuite de secret |

Références d'exploitation (non procédurales) : `docs/ops/` (développement local, données de démo, historique du déploiement).
