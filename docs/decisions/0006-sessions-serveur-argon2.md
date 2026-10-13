# ADR-0006 — Sessions côté serveur et Argon2 (au lieu d'Auth.js)

- Statut : accepté (remplace l'intention « Auth.js » de `docs/TEAM.md`)
- Date : 2026-10-07 (consigné le 2026-10-13)

## Contexte
Comptes locaux en phase 1, exigences de délais d'inactivité et absolu, verrouillage, limite de débit (R-AC-4, R-AC-5, R-NF-12). L'équipe avait prévu Auth.js ; l'implémentation a retenu une solution plus simple et entièrement maîtrisée.

## Décision
Sessions stockées en base (`packages/db/src/auth.ts`), cookie `HttpOnly; SameSite=Lax` (`Secure` en HTTPS), mots de passe **Argon2** (`@node-rs/argon2`), politique de mot de passe et délais réglables par l'administrateur, limite de débit par IP et par compte.

## Conséquences
- Web sans état, plusieurs instances possibles.
- L'ouverture à Entra ID / OIDC / SAML (OIM) reste à faire : ajouter un fournisseur qui crée la même session serveur. Nouvel ADR à ce moment-là.
