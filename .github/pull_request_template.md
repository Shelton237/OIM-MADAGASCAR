## Quoi et pourquoi

<!-- Le changement et la raison (lien ClickUp, exigence SRS R-xx-n, bug). -->

## Vérifications

- [ ] Tests ajoutés ou mis à jour pour chaque comportement nouveau
- [ ] CI verte (lint, typecheck, migrations, tests, build, licences, images)
- [ ] Entrée dans `CHANGELOG.md` (« Non publié »), avec la rubrique **Exploitation** si le déploiement demande une action
- [ ] Docs à jour : `docs/api/`, `docs/architecture.md`, runbooks, ADR si décision structurante
- [ ] Textes FR et EN, mêmes variables ICU
- [ ] Interface : jetons de design uniquement, accessible, sans défilement horizontal à 360 px (captures jointes)
- [ ] Aucun secret, aucune donnée réelle ; données personnelles exclues ou absentes des logs
- [ ] Migration : nouvelle (jamais modifiée), réversible, numéro suivant (ADR-0016)

## Déploiement

<!-- Variables d'environnement, scripts à relancer, migrations, risques, retour arrière. "Aucune action" sinon. -->
