# ADR-0002 — PostgreSQL 16 + PostGIS pour tout, files pg-boss

- Statut : accepté
- Date : 2026-10-07

## Contexte
Données géographiques (unités administratives, frontières, sites), charges KoBo variables, agrégats, files de tâches. Hébergement modeste et licences permissives.

## Décision
Une seule base **PostgreSQL 16 + PostGIS** : JSONB pour les charges KoBo, `submissions` partitionnée par mois, agrégats pré-calculés, et la file de tâches **pg-boss** (MIT) dans la même base. Pas de Redis, pas de stockage objet.

## Conséquences
- Un seul service à sauvegarder et à superviser ; transactions entre données et tâches.
- Le worker doit se connecter directement à PostgreSQL (LISTEN/NOTIFY), pas via PgBouncer en mode transaction.
- La volumétrie de la file reste à surveiller (rétention pg-boss), y compris parce que les charges de webhook y transitent avant le retrait des champs personnels.
