# Runbooks (procédures)

Procédures pas à pas, écrites pour être suivies sans contexte. Chaque runbook dit **qui** l'exécute. Si une étape ne correspond plus à la réalité, corriger le runbook dans la même PR que le changement.

| Runbook | Qui | Quand |
|---|---|---|
| [publier-une-version.md](publier-une-version.md) | agent de développement (prépare), Fabrice (accorde) | Après fusion de PR, pour figer une version `vX.Y.Z` |
| [deploiement.md](deploiement.md) | automatique, surveillé par Saturin | Toute fusion sur `main` est déployée ; suivi, recette, relance, retour arrière |
| [kobo-jour-j.md](kobo-jour-j.md) | administrateur de la plateforme | Brancher le compte KoBo réel de l'OIM |
| [import-referentiel-geo.md](import-referentiel-geo.md) | administrateur de la plateforme | Charger unités, frontières COD-AB et sites |
| [reprise-apres-sinistre.md](reprise-apres-sinistre.md) | Saturin | Sauvegardes, test de restauration, perte du serveur, fuite de secret |
| [configurer-ia.md](configurer-ia.md) | administrateur de la plateforme (choix du fournisseur : Fabrice avec l'OIM) | Brancher ou changer le fournisseur d'IA de la rédaction assistée (Azure OpenAI, Claude, compatible OpenAI) |
| [configurer-pdf.md](configurer-pdf.md) | Saturin (serveur) ; mise en service décidée par Fabrice | Activer, vérifier ou couper la conversion PDF des rapports (service Gotenberg, profil Compose `pdf`) |
| [rapports-programmes.md](rapports-programmes.md) | analyste ou chef de projet (programmation) ; Saturin (messagerie, service PDF) ; destinataires validés par Fabrice avec l'OIM | Programmer un bulletin, le diffuser par e-mail, activer les copies PDF, lire l'historique des envois |

Références d'exploitation : `docs/ops/` (développement local, données de démo, pipeline de déploiement `production-deployment.md`).
