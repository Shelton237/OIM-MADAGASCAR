# Runbooks (procédures)

Procédures pas à pas, écrites pour être suivies sans contexte. Chaque runbook dit **qui** l'exécute. Si une étape ne correspond plus à la réalité, corriger le runbook dans la même PR que le changement.

| Runbook | Qui | Quand |
|---|---|---|
| [publier-une-version.md](publier-une-version.md) | agent de développement (prépare), Fabrice (accorde) | Après fusion de PR, pour figer une version `vX.Y.Z` |
| [deploiement.md](deploiement.md) | automatique, surveillé par Saturin | Toute fusion sur `main` est déployée ; suivi, recette, relance, retour arrière |
| [kobo-jour-j.md](kobo-jour-j.md) | administrateur de la plateforme | Brancher le compte KoBo réel de l'OIM |
| [import-referentiel-geo.md](import-referentiel-geo.md) | administrateur de la plateforme | Charger unités, frontières COD-AB et sites |
| [reprise-apres-sinistre.md](reprise-apres-sinistre.md) | Saturin | Sauvegardes (`deploy/scripts/backup.sh`, cron), test de restauration (`restore-test.sh`), perte du serveur, fuite de secret |
| [supervision.md](supervision.md) | Saturin | Surveillance externe de `/api/health`, santé du worker, signal de vie des sauvegardes, journaux, dépendances |
| [alertes.md](alertes.md) | Saturin (escalade Fabrice) | Une alerte de la pile Prometheus optionnelle (ou d'UptimeRobot / healthchecks.io) arrive : niveau, délai, diagnostic, correction |
| [test-de-charge.md](test-de-charge.md) | Saturin (copie de test) | Avant la production OIM et après tout changement du chemin de lecture : un million de soumissions synthétiques, `scripts/loadtest/` |
| [carte-contexte.md](carte-contexte.md) | agent de développement (fichier), administrateur (configuration) | Remplacer le contexte géographique de la carte par Natural Earth ; formes des points d'entrée ; flux vers l'étranger |
| [reprise-apres-sinistre.md](reprise-apres-sinistre.md) | Saturin | Sauvegardes, test de restauration, perte du serveur, fuite de secret |
| [configurer-ia.md](configurer-ia.md) | administrateur de la plateforme (choix du fournisseur : Fabrice avec l'OIM) | Brancher ou changer le fournisseur d'IA de la rédaction assistée (Azure OpenAI, Claude, compatible OpenAI) |
| [qualite-des-donnees.md](qualite-des-donnees.md) | administrateur de la plateforme (règles : Fabrice avec l'OIM) ; relecteurs pour les lots rouverts | Configurer les contrôles de qualité d'un formulaire, retraiter après la migration 0075, traiter un lot « Modifié après validation » |
| [suppression-et-droit-acces.md](suppression-et-droit-acces.md) | administrateur de la plateforme (rôle de base et export d'audit : Saturin) | Demande d'accès ou d'effacement d'une personne ; durées de conservation ; durcissement du journal d'audit |
| [configurer-notifications.md](configurer-notifications.md) | administrateur de la plateforme (canaux payants : Fabrice avec l'OIM ; SMTP : Saturin) | Brancher e-mail, Teams, webhook, SMS (Twilio ou agrégateur local), WhatsApp ; plafonds, heures calmes, escalade, consentement |
| [configurer-pdf.md](configurer-pdf.md) | Saturin (serveur) ; mise en service décidée par Fabrice | Activer, vérifier ou couper la conversion PDF des rapports (service Gotenberg, profil Compose `pdf`) |
| [dependances-et-vulnerabilites.md](dependances-et-vulnerabilites.md) | agent de développement (corrige ou excepte) ; Saturin (relit) ; Fabrice (fusionne) | La CI échoue sur `pnpm audit` (avis haut ou critique) ; alerte Dependabot ; exception datée dans `security/audit-exceptions.json` |
| [comptes-et-acces.md](comptes-et-acces.md) | utilisateur (enrôlement) ; administrateur de la plateforme (réinitialisation, obligation par rôle : Fabrice avec l'OIM) | Activer la vérification en deux étapes, réinitialiser le second facteur d'un collègue qui a perdu son téléphone, régler les rôles obligatoires et le délai de grâce |
| [power-bi.md](power-bi.md) | administrateur ou chef de projet (jeton) ; partenaire (Power BI Desktop et Service) | Donner au ministère, à l'OMS ou à un cluster un accès Power BI / Excel aux agrégats validés : jeton, connecteur OData, modèle de données (`docs/powerbi/`), rafraîchissement planifié, vérification du journal des accès |
| [dhis2.md](dhis2.md) | administrateur (cible, correspondances, essais à blanc) ; Fabrice avec l'OIM et le ministère (identifiants, mise en service) | Préparer l'export DHIS2 : ce qu'il faut demander au ministère, produire et télécharger l'essai à blanc `dataValueSets`, le faire valider, passer en transmission réelle |
| [rapports-programmes.md](rapports-programmes.md) | analyste ou chef de projet (programmation) ; Saturin (messagerie, service PDF) ; destinataires validés par Fabrice avec l'OIM | Programmer un bulletin, le diffuser par e-mail, activer les copies PDF, lire l'historique des envois |

Références d'exploitation : `docs/ops/` (développement local, données de démo, pipeline de déploiement `production-deployment.md`).
