# Publier une version

Règles de numérotation : ADR-0014 (SemVer). Une version = une balise annotée `vX.Y.Z` sur `main`, avec une section datée dans `CHANGELOG.md`.

## 1. Préparer (agent de développement, dans une PR `release/vX.Y.Z`)

1. Vérifier que toutes les PR prévues sont fusionnées sur `main` et que la CI de `main` est verte.
2. Choisir le numéro : correctif (corrections seules), mineur (fonctionnalité, migration compatible, nouveau réglage), majeur (contrat cassé, migration irréversible).
3. Dans `CHANGELOG.md` : renommer « Non publié » en `## [X.Y.Z] - AAAA-MM-JJ`, rouvrir une section « Non publié » vide, vérifier que chaque entrée dit **quoi** et **pourquoi**, et lister les actions d'exploitation (variables d'environnement, scripts à relancer, migrations).
4. Mettre la même version dans tous les `package.json` :
   ```bash
   V=X.Y.Z
   for f in package.json apps/*/package.json apps/worker/*/package.json packages/*/package.json; do
     sed -i -E '0,/"version": "[^"]+"/s//"version": "'"$V"'"/' "$f"
   done
   grep -h '"version"' package.json apps/*/package.json apps/worker/*/package.json packages/*/package.json | sort | uniq -c   # une seule ligne attendue
   ```
5. Ouvrir la PR, CI verte, revue de Saturin, fusion avec l'accord de Fabrice.

## 2. Baliser (après fusion)

```bash
git checkout main && git pull --ff-only
git tag -a vX.Y.Z -m "MDP X.Y.Z" && git push origin vX.Y.Z
```

Puis créer la *release* GitHub avec le texte de la section du CHANGELOG :

```bash
gh api repos/CARE-BUSINESS-CONSULTING/oim-madagascar/releases -X POST \
  -f tag_name=vX.Y.Z -f name="MDP X.Y.Z" -F body=@<(awk '/^## \[X.Y.Z\]/{f=1;next}/^## \[/{f=0}f' CHANGELOG.md)
```

## 3. Déployer

`docs/runbooks/deploiement.md`, avec `IMAGE_TAG=vX.Y.Z`.
