# Test de charge

Exécutant : **Saturin** (environnement de test), résultat lu par Fabrice et l'agent de développement. But : vérifier R-NF-6 (un écran en moins de 3 s) avec **environ un million de soumissions** et plusieurs utilisateurs simultanés, avant la mise en production OIM et après tout changement du chemin de lecture.

**Jamais contre l'instance de production ou de démonstration partagée** : le test charge le serveur et l'amplification écrit dans la base. On travaille sur une **copie de test**.

## 1. Préparer une copie de test

Sur une machine de test (ou, à défaut, sur le serveur avec une base distincte et dans un créneau calme) :

1. Une pile MDP identique (même `deploy/docker-compose.prod.yml`, mêmes images `sha-<commit>`, mêmes limites mémoire que la production visée), avec un `deploy/.env` de test (`DEMO_MODE=true`, `KOBO_*` factices, aucun secret de production).
2. Une base dont le **nom contient `loadtest`, `staging` ou `test`** (par exemple `POSTGRES_DB=mdp_loadtest`) : le script d'amplification refuse tout autre nom.
3. Migrations puis jeu de démonstration et comptes de démonstration (`docs/ops/demo-data.md`) :
   `dc run --rm migrate pnpm db:migrate`, `dc run --rm -e DEMO_SEED=1 migrate pnpm db:seed-demo`, puis `seed-demo-users.ts`.
4. Amplification à environ un million de soumissions (37 261 × 27), depuis une copie du dépôt au même commit (le dossier `scripts/` n'est pas livré avec les releases ; `mdp` = `POSTGRES_USER` du `.env` de test) :

   ```bash
   dc exec -T db psql -U mdp -d mdp_loadtest -v ON_ERROR_STOP=1 -v scale=27 -f - < scripts/loadtest/amplify-demo.sql
   ```

   Chaque copie garde le jour, le lieu, le formulaire, le lot et les réponses de son original (synthétiques), avec de nouveaux identifiants et le marqueur `_loadtest_copy`. Relancer avec un autre `scale` remplace les copies ; `scale=1` les retire. Les indicateurs sont marqués à reconstruire : le worker les recalcule à la minute suivante (plusieurs minutes à un million ; suivre `dc logs -f worker`). Attendre que `GET /api/analytics/context?projectId=…` donne un `asOf` postérieur à l'amplification.

   Ne **pas** relancer `db:seed-demo` sur la copie amplifiée : il voit un nombre de soumissions différent et réécrit la démo (les copies disparaissent).

Le générateur de démonstration lui-même n'a pas de facteur d'échelle : ses totaux sont fixés par la maquette et vérifiés par les tests ; l'amplification est une étape séparée, réservée aux copies de test.

## 2. Lancer le test

Depuis un poste avec Node.js 22 (aucune dépendance à installer), proche du serveur testé pour ne pas mesurer le réseau :

```bash
LOADTEST_BASE_URL=https://mdp-loadtest.example \
LOADTEST_CONFIRM_HOST=mdp-loadtest.example \
LOADTEST_EMAIL=analyste@demo.mdp.test LOADTEST_PASSWORD='…' \
LOADTEST_CONCURRENCY=20 LOADTEST_DURATION_S=300 LOADTEST_OUT=loadtest-$(date +%F).json \
node scripts/loadtest/loadtest.mjs
```

| Variable | Rôle (défaut) |
|---|---|
| `LOADTEST_BASE_URL`, `LOADTEST_CONFIRM_HOST` | Cible ; l'hôte doit être répété (garde-fou contre une mauvaise cible) |
| `LOADTEST_EMAIL`, `LOADTEST_PASSWORD` | Compte de démonstration sans MFA (une seule connexion) |
| `LOADTEST_PROJECT_ID` | Projet (premier projet lisible) |
| `LOADTEST_CONCURRENCY`, `LOADTEST_DURATION_S` | Utilisateurs simultanés (10), durée (60 s) |
| `LOADTEST_SCENARIOS` | `dashboard,map,fmp,filters` |
| `LOADTEST_FIELDS` | Filtre de champ du scénario `filters` (`[{"field":"sex","op":"eq","values":["female"]}]`) |
| `LOADTEST_P95_BUDGET_MS`, `LOADTEST_MAX_ERROR_RATE` | Seuils d'échec : p95 d'un scénario (3000 ms), taux d'erreur (0,01) |
| `LOADTEST_TIMEOUT_MS`, `LOADTEST_OUT` | Délai par requête (30 s), rapport JSON |

Scénarios (un « tour » = un écran) : **dashboard** (indicateurs, chiffres clés avec évolution sur 7 jours, séries hebdomadaires des indicateurs KPI), **map** (couches, frise, choroplèthe des districts, symboles des sites), **fmp** (points de suivi : synthèse, liste, puis KPI, origines et profil d'un site), **filters** (requête filtrée sur un champ de formulaire, servie depuis les observations : le chemin coûteux). La période est celle des 90 derniers jours qui contiennent des données (frise de la carte).

## 3. Lire le résultat

Le script affiche, par requête et par scénario : nombre, erreurs, p50, p95, p99, max (ms) et codes HTTP, puis le débit et le taux d'erreur. Code de sortie 1 si un scénario dépasse le budget p95 ou si le taux d'erreur dépasse le seuil.

Repères (`docs/api/analytics-performance.md`) : les lectures d'agrégats coûtent quelques millisecondes et ne dépendent pas du nombre de soumissions ; le scénario `filters` grandit avec le volume (lecture des observations, résultat mis en cache 60 s et calculs identiques simultanés partagés). Pendant le test, surveiller sur le serveur `docker stats` (mémoire proche de `*_MEM_LIMIT`), les requêtes lentes de PostgreSQL (`dc logs db | grep duration:`) et les erreurs `statement timeout`.

Faire varier une chose à la fois : 10, 20 puis 50 utilisateurs ; `DB_MEM_LIMIT` 512 Mo puis 1 Go avec les réglages `PG_*` correspondants (`docs/ops/production-deployment.md`).

## 4. Consigner

Dans ClickUp (liste `06 — S5 · Recette, sécurité & déploiement`) : date, commit, machine et limites mémoire, volume (`scale`), concurrence, durée, tableau du script (ou le fichier `LOADTEST_OUT`), observations serveur, conclusion (R-NF-6 tenu ou non). Tout dépassement = tâche pour l'agent de développement avec le scénario et la requête lente.

## 5. Nettoyer

`scale=1` retire les copies ; ou supprimer la base de test. Ne jamais copier une base amplifiée vers la production.
