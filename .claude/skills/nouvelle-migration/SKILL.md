---
name: nouvelle-migration
description: Écrire une migration SQL de MDP (packages/db/migrations) sans casser la production — numérotation, règle expand/contract, réversibilité, verrous, schéma Drizzle, tests. À utiliser dès qu'une table, une colonne, un index, une vue, une fonction ou un déclencheur change.
---

# Nouvelle migration

## Règles
1. **Jamais** modifier ni renuméroter une migration existante : elle est peut-être déjà appliquée en production. On en écrit une nouvelle.
2. Numéro : le suivant après le plus grand de `packages/db/migrations/` (0070 et plus, ordre de création, ADR-0016). Vérifier aussi les branches ouvertes : `git ls-tree -r --name-only origin/<branche> packages/db/migrations`.
3. Deux fichiers : `NNNN_nom.up.sql` et `NNNN_nom.down.sql` (le retour exact ; la CI applique, annule puis réapplique tout).
4. **Expand / contract** : les migrations tournent pendant que l'ancienne version de l'application tourne encore, et un retour arrière relance l'ancien code sur le nouveau schéma. Donc une migration **ajoute** seulement : table, colonne nullable ou avec défaut, index, vue compatible, fonction de même signature. Renommer, supprimer, rendre `NOT NULL`, changer un type : en deux versions (ajouter et écrire des deux côtés ; une version plus tard, retirer).
5. Verrous : chaque transaction a `lock_timeout` 5 s et `statement_timeout` 15 min. Une réécriture de grosse table (`ALTER ... TYPE`, colonne générée stockée, index non concurrent sur `submissions`) se signale dans la PR et le CHANGELOG (créneau calme).
6. Extension facultative (PostGIS, `pg_stat_statements`) : bloc `DO` tolérant, sur le modèle de 0020 et 0086.
7. Commentaire en tête : pourquoi la migration existe, exigence ou constat d'audit, effets.

## Ensuite
- Schéma Drizzle à jour (`packages/db/src/schema-*.ts`), même pour une table lue en SQL brut.
- Test d'intégration qui exerce le nouvel objet sur base réelle.
- `CHANGELOG.md`, rubrique « Exploitation » : numéro, « additive, réversible », variable éventuelle, réécriture éventuelle.
- Toute lecture directe de `submissions` filtre `superseded_by IS NULL AND kobo_deleted_at IS NULL` (ADR-0010).
