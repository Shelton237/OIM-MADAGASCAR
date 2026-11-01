# Dépendances et vulnérabilités : l'audit bloquant de la CI

**Qui** : l'agent de développement (corrige ou excepte, en PR) ; Saturin (relit l'exception) ; Fabrice (accorde la fusion). **Quand** : à chaque PR dont le job « Dependency licenses » échoue sur l'étape *Audit production dependencies*, et à chaque alerte Dependabot haute ou critique.

Depuis novembre 2026 (audit externe, écart B7), `pnpm audit --prod --audit-level=high` **bloque** la fusion. L'étape écrit la sortie JSON de pnpm dans `audit.json` (joint à l'artefact `license-report` du run) et `scripts/audit-check.mjs` décide :

- un avis **haut** ou **critique** sur une dépendance de production, non excepté → échec ;
- une exception **expirée** → échec (même si l'avis n'a pas changé) ;
- sortie de pnpm illisible (registre injoignable, erreur pnpm) → échec, avec les premières lignes de la sortie ;
- les avis modérés et faibles sont lus mais n'arrêtent rien ; les exceptions qui ne correspondent plus à aucun avis sont listées « à retirer ».

Le résumé est sur la page du run (*Summary*). Les tests du script : `node --test scripts/audit-check.test.mjs` (exécutés aussi par la CI).

## 1. La CI échoue sur un avis : que faire

1. Lire le résumé du run : identifiant (`GHSA-…`), paquet, titre, versions corrigées, lien.
2. **Corriger d'abord.** Dans l'ordre : (a) une PR Dependabot existe → la faire passer ; (b) sinon, mettre à jour le paquet qui dépend de la version vulnérable (`pnpm why <paquet>` dit qui l'amène, `pnpm update <paquet> --latest` ou le champ `pnpm.overrides` du `package.json` racine pour une dépendance transitive) ; (c) vérifier `pnpm install --frozen-lockfile`, `pnpm test`, licences inchangées (ADR-0003).
3. **Si la correction n'est pas possible tout de suite** (pas de version corrigée, mise à jour majeure à qualifier, avis non applicable à notre usage) : ajouter une exception **datée** (§2) dans la même PR, avec une tâche ClickUp (liste `00` sécurité) qui porte la date d'expiration.
4. Ne jamais contourner autrement : pas de `continue-on-error`, pas de `--audit-level=critical`, pas de suppression de l'étape. Le fichier d'exceptions est le seul chemin et il est relu par Saturin.

## 2. Le fichier d'exceptions : `security/audit-exceptions.json`

```json
{
  "exceptions": [
    {
      "id": "GHSA-xxxx-yyyy-zzzz",
      "package": "nom-du-paquet",
      "reason": "Pourquoi l'avis ne s'applique pas ou comment il est suivi (PR Dependabot #…, tâche ClickUp …).",
      "expires": "2026-12-01"
    }
  ]
}
```

- `id` : identifiant GitHub Advisory (`GHSA-…`, préféré) ou identifiant numérique de l'avis npm ; un identifiant mal formé fait échouer le script.
- `reason` : au moins dix caractères ; dire **pourquoi** (code non atteint, entrée jamais contrôlée par un tiers, correctif en cours) et **où c'est suivi**.
- `expires` : `AAAA-MM-JJ`. **30 jours au plus** pour une exception temporaire (« à traiter via Dependabot PR #… ») ; jusqu'à 6 mois pour un avis documenté comme non applicable, à réexaminer à l'échéance. Une exception sans fin n'existe pas.
- Retirer l'entrée dès que l'avis disparaît (le résumé du run le signale).

## 3. Alerte Dependabot entre deux PR

Dependabot ouvre des PR de mise à jour de sécurité sur `main`. Une PR Dependabot passe par la même CI ; si elle est verte et que le CHANGELOG n'est pas concerné (dépendance transitive), Fabrice peut la fusionner directement (= mise en production, ADR-0017). Une mise à jour **majeure** d'une dépendance applicative (Next.js, Drizzle, MapLibre, ECharts…) se traite comme une fonctionnalité : branche, tests manuels de `docs/qa/`, CHANGELOG.

## 4. Vérifier en local

```bash
pnpm audit --prod --audit-level=high --json > /tmp/audit.json || true
node scripts/audit-check.mjs /tmp/audit.json security/audit-exceptions.json
```

Sans accès au registre npm (environnement isolé), la commande échoue : seule la CI de la PR fait foi.

## 5. Ce que l'audit ne couvre pas

- Les dépendances de développement (`--prod`) : elles ne tournent pas en production, mais une compromission de la chaîne de build reste possible ; les PR Dependabot les concernant sont traitées au fil de l'eau.
- Les images Docker de base (`postgis/postgis`, `edoburu/pgbouncer`, `node`) : épinglées dans `deploy/` et revues par Saturin à chaque mise à niveau (`docs/ops/production-deployment.md`).
- Les licences : job séparé `check-licenses.mjs` (ADR-0003).
