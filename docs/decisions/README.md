# Décisions d'architecture (ADR)

Une décision structurante = un fichier `NNNN-titre-court.md`, jamais réécrit après acceptation : une décision qui change est **remplacée** par un nouvel ADR qui le dit (« remplace ADR-00XX »), et l'ancien passe au statut « remplacé ».

| N° | Décision | Statut |
|---|---|---|
| [0001](0001-monorepo-typescript.md) | Monorepo TypeScript (pnpm + Turborepo) | accepté |
| [0002](0002-postgresql-postgis-pgboss.md) | PostgreSQL + PostGIS pour tout, files pg-boss | accepté |
| [0003](0003-licences-permissives.md) | Licences permissives uniquement | accepté |
| [0004](0004-rien-en-dur-configuration.md) | Rien de codé en dur, la configuration pilote le métier | accepté |
| [0005](0005-agregats-precalcules.md) | Les écrans lisent des agrégats pré-calculés | accepté |
| [0006](0006-sessions-serveur-argon2.md) | Sessions côté serveur et Argon2 | accepté |
| [0007](0007-deploiement-hote-partage-apache.md) | Docker Compose sur hôte partagé, Apache en frontal | accepté (démo), complété par 0017 |
| [0008](0008-jetons-maquette-charte-oim.md) | Jetons alignés sur la maquette ; charte OIM en attente | accepté (provisoire) |
| [0009](0009-mode-demo-donnees-synthetiques.md) | Mode démonstration et données synthétiques | accepté |
| [0010](0010-cycle-de-vie-soumissions-kobo.md) | Cycle de vie des soumissions KoBo | accepté |
| [0011](0011-exclusion-donnees-personnelles.md) | Exclusion des données personnelles avant stockage | accepté |
| [0012](0012-regroupement-automatique-en-lots.md) | Regroupement automatique en lots | accepté |
| [0013](0013-modele-de-maintenance-agents.md) | Agent de développement + revue humaine | accepté |
| [0014](0014-versionnage-semantique.md) | Versionnage sémantique, CHANGELOG, balises | accepté |
| [0015](0015-supervision-prometheus.md) | Supervision Prometheus, sans Grafana | proposé |
| [0016](0016-numerotation-des-migrations.md) | Numérotation des migrations | accepté |
| [0017](0017-livraison-continue.md) | Livraison continue : images GHCR, déploiement automatique de `main` | accepté |
| [0018](0018-fournisseurs-ia.md) | Fournisseurs d'IA (compatible OpenAI, Azure OpenAI, Claude) et contrôles de la rédaction assistée | accepté |
| [0019](0019-gel-des-lots-valides.md) | Gel des lots validés (photographie, réouverture sur changement KoBo) et indicateurs de qualité réels | accepté |
| [0020](0020-rapports-graphiques-pdf-diffusion.md) | Rapports automatisés : graphiques Word natifs, PDF par un service séparé (Gotenberg), diffusion programmée par e-mail | accepté |
| [0021](0021-passerelle-de-notifications.md) | Passerelle de notifications unique : e-mail, Teams/webhook, SMS, WhatsApp | accepté |
| [0022](0022-retention-et-minimisation.md) | Conservation, minimisation et sorties sûres des données (SSRF, secrets liés à l'origine, petits effectifs, audit) | accepté |
| [0023](0023-import-xlsform-hors-ligne.md) | Import des XLSForm hors ligne (FMR, FMS), préréglages de normalisation, rattachement différé aux projets KoBo | accepté |
| [0024](0024-rapports-powerpoint.md) | Rapports PowerPoint : le tableau de bord de la mission comme troisième format du moteur de rapports (graphiques natifs, numérotation, effectifs, moyennes par jour observé) | accepté |
| [0025](0025-validation-trois-niveaux.md) | Validation à trois niveaux (mission, équipe régionale, siège) : rôle `regional_reviewer`, état `regional_review`, règle des quatre yeux, analyse après validation, mode Data Validator | accepté |
| [0026](0026-csp-appliquee.md) | Content Security Policy appliquée : nonce par requête et `'strict-dynamic'` pour les scripts, styles en ligne tolérés et mesurés par une politique stricte en observation, récepteur de rapports, repli `CSP_REPORT_ONLY` | accepté |
| [0027](0027-exclusion-en-amont-et-conservation-par-defaut.md) | Exclusion des champs personnels dès la réception (boîte d'attente du webhook) et durée de conservation par défaut explicite (amende 0011 et 0022) | accepté |
| [0028](0028-second-facteur.md) | Second facteur TOTP sans dépendance, obligation par rôle avec délai de grâce, appareils de confiance, chemin vers un fournisseur OIDC | accepté |
| [0029](0029-source-de-verite-et-couche-de-partage.md) | MDP source de vérité des données validées ; Power BI couche de partage alimentée par le flux OData/CSV (agrégats validés et publiés, petits effectifs masqués, jetons partenaires) ; DHIS2 préparé par essai à blanc | accepté (2 nov. 2026) |
| [0030](0030-langue-des-livrables.md) | Langue des livrables : rapports, brouillons IA, catalogue et modèles en français, anglais et malagasy ; interface FR/EN inchangée ; nombres `fr-MG`, dates `mg` | accepté |

## Modèle

```markdown
# ADR-NNNN — Titre

- Statut : proposé | accepté | remplacé par ADR-XXXX
- Date : AAAA-MM-JJ

## Contexte
Le problème, les contraintes (exigences SRS citées), ce qui a été envisagé.

## Décision
Ce qui est décidé, formulé pour être appliqué sans interprétation.

## Conséquences
Ce que ça implique, ce qui reste à faire, les risques acceptés.
```
