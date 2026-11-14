# MDP - Mobility Data Platform (OIM Madagascar)

Plateforme de données de mobilité pour l'OIM Madagascar : ingestion KoboToolbox,
workflow de validation, tableaux de bord, carte interactive, alertes, rapports
et export (DHIS2 en premier connecteur).

Prepared by Care Business Consulting (CBC) / Thara Services.
**Confidentiel** - voir `docs/` (SRS MDP-SRS-001 v0.1, provisoire).

## Pour commencer

- **Agents de développement et développeurs** : lire `CLAUDE.md` (consignes), puis `docs/architecture.md`.
- **Exploitation** : `docs/runbooks/` ; ce qui change à chaque version : `CHANGELOG.md`.
- **Équipe qui reprend le projet** : `docs/transfert/README.md` (guide de reprise), puis `CONTRIBUTING.md`.
- **Index de toute la documentation** : `docs/README.md`.

Version courante : **1.5.0** (voir `CHANGELOG.md`).

## Contenu

| Chemin | Description |
|---|---|
| `docx/MDP-SRS-001_Mobility_Data_Platform_SRS_v0.1.pdf` | Cahier des charges Phase 1 |
| `docx/mdp-v2.html` | Maquette de démonstration (étape S2), autonome |

## Principes

- Aucun questionnaire ni indicateur codé en dur.
- Dimension « pays » présente dès le départ (Madagascar seul en Phase 1).
- Pas de secret ni de donnée réelle dans le dépôt : utiliser `.env` (voir `.env.example`).

## Environnements

- Production / démo : https://oim-madagascar.carebusinessconsulting.com
