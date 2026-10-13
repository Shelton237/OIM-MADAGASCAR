# ADR-0009 — Mode démonstration et données synthétiques

- Statut : accepté
- Date : 2026-10-13

## Contexte
La démo a été construite sans aucune donnée ni accès OIM, à partir des chiffres du rapport « Round 1 Mahajanga ». Elle doit paraître complète sans jamais être confondue avec une collecte réelle.

## Décision
- Données : projet « (démo) » avec `settings.demo = true`, créé par `DEMO_SEED=1 pnpm db:seed-demo` (idempotent, `--reset` pour retirer), comptes `*@demo.mdp.test` (domaine réservé, aucun courriel ne peut partir), noms fictifs.
- Instance : `DEMO_MODE=true` affiche le badge « Environnement de démonstration » et remplace les durées relatives (« il y a 6 min ») par des dates fixes.
- Les réglages propres à la démo (droits élargis du workflow) ne sont jamais les valeurs par défaut du produit.

## Conséquences
- En production réelle : `DEMO_MODE=false` et pas de projet de démo.
