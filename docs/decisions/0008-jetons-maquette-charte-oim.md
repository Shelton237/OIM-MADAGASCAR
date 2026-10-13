# ADR-0008 — Jetons de design alignés sur la maquette approuvée ; charte OIM en attente

- Statut : accepté (provisoire jusqu'à la réponse de l'OIM à la question 17)
- Date : 2026-10-08

## Contexte
`docs/design/00-design-system.md` décrit une palette relevée sur le site IOM (bleu `#0033A0`, barre supérieure bleue). La maquette approuvée `docx/mdp-v2.html`, sur laquelle la démo a été construite, utilise un bleu `#1F4FD8` et une barre supérieure blanche.

## Décision
Les jetons (`tokens.css`) suivent **la maquette approuvée**. La palette IOM reste documentée et prête ; elle sera appliquée quand l'OIM confirmera sa charte. La bascule ne doit modifier que `tokens.css` (règle anti-dérive, `docs/design-system.md`).

## Conséquences
- Résorber les couleurs en dur hors jetons avant la bascule (dette listée dans `docs/design-system.md` §4).
