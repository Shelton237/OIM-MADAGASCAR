# Laboratoire DHIS2 (données synthétiques uniquement)

Instance DHIS2 jetable pour tester le connecteur d'export de la plateforme contre un **vrai DHIS2**, sans le ministère ni aucune donnée réelle. Niveau de preuve « lab » (voir `docs/runbooks/dhis2.md` §6 : faux serveur / laboratoire / national).

> **Règles** : jamais de donnée réelle (ni individuelle ni agrégée de l'OIM) ; jamais de connexion à une instance nationale ou partenaire (les scripts refusent tout hôte autre que la boucle locale) ; jamais exposé sur le réseau (port publié sur `127.0.0.1` seulement) ; jamais sur le serveur de production. Les identifiants (`uid`) du jeu de métadonnées sont **FICTIFS** et ne disent rien de ceux du ministère.

## Contenu

| Fichier | Rôle |
|---|---|
| `docker-compose.yml` | DHIS2 (image officielle `dhis2/core`, tag épinglé) + base `postgis/postgis:16-3.4` non publiée, réseau interne, limites mémoire/CPU, `dhis.conf` généré au démarrage sans secret réel |
| `seed/metadata.json` | métadonnées synthétiques au format `POST /api/metadata` (généré, ne pas éditer à la main) |
| `seed/generate-metadata.mjs` | produit `metadata.json` à partir des unités et indicateurs du jeu de démonstration ; `--check` pour vérifier qu'il est à jour |
| `seed/init-env.mjs` | crée `deploy/lab/dhis2/.env` (ignoré par git, mode 600) avec des mots de passe de labo aléatoires |
| `seed/wait.mjs` | attend que DHIS2 réponde (`/api/system/info`), délai `DHIS2_LAB_WAIT_SECONDS` (900 s) |
| `seed/seed.mjs` | importe les métadonnées, lit le rapport d'import, vérifie jeux de données, unités et connexion du compte de service ; idempotent (`--expect-no-create` au second passage) |
| `seed/reset.mjs` | supprime les valeurs des jeux de données du labo (`--metadata` : aussi les métadonnées) |
| `seed/lib.test.mjs` | contrôles hors ligne : `node --test deploy/lab/dhis2/seed/lib.test.mjs` |
| `summary.mjs` | résumé Markdown d'une exécution (rapport vitest + fichier de preuves) |

Licences : DHIS2 core est sous **BSD-3-Clause** (Université d'Oslo), compatible avec la politique du dépôt (ADR-0003). La base utilise PostGIS (GPL-2.0) comme service séparé, exactement comme la CI et la base de production de la plateforme ; rien n'est lié ni redistribué. Aucun de ces composants n'entre dans les images de la plateforme.

## Ressources

Environ **4 Go de RAM** (DHIS2 plafonné à 3 Go dont 2 Go de tas Java, base à 1 Go), 3 CPU au plus, 3 à 5 Go de disque (images + base). Premier démarrage : **5 à 15 minutes** (migrations de la base DHIS2). Ne pas lancer sur le serveur partagé de production (disque et mémoire déjà tendus).

## Démarrer

Prérequis : Docker avec Compose **2.23.1 ou plus** (`configs.content`), Node 22.

```bash
node deploy/lab/dhis2/seed/init-env.mjs                     # une fois : mots de passe de labo dans deploy/lab/dhis2/.env
docker compose -f deploy/lab/dhis2/docker-compose.yml up -d
node deploy/lab/dhis2/seed/wait.mjs                         # attend la santé (affiche la version)
node deploy/lab/dhis2/seed/seed.mjs                         # métadonnées synthétiques + compte de service
```

Interface : http://127.0.0.1:8080 (compte d'usine DHIS2 `admin` / `district` d'une base vide : valeur publique, propre au labo local ; la changer si la machine est partagée, puis poser `DHIS2_LAB_ADMIN_PASSWORD`). Autre version : `DHIS2_LAB_IMAGE=dhis2/core:<tag>`. Autre port : `DHIS2_LAB_PORT`.

## Lancer les tests « lab » en local

Avec une base de test de la plateforme (`DATABASE_URL_TEST`, nom contenant « test », **vidée** par les tests) :

```bash
set -a; . deploy/lab/dhis2/.env; set +a
export ALLOW_INSECURE_OUTBOUND=true OUTBOUND_ALLOWED_PRIVATE_HOSTS=127.0.0.1
pnpm --filter @mdp/integrations exec vitest run test/lab
```

Sans `DHIS2_LAB_URL`, ces tests sont ignorés (message en tête d'exécution) : la CI ordinaire ne les lance pas. En CI : workflow manuel **« DHIS2 lab (manual) »** (`.github/workflows/lab-dhis2.yml`), qui publie un résumé et l'artefact `dhis2-lab-evidence-<run>` (rapport vitest JSON, preuves par scénario, journaux du seed, fin du journal DHIS2).

## Réinitialiser

```bash
node deploy/lab/dhis2/seed/reset.mjs                               # valeurs seulement (les tests le font aussi au début)
node deploy/lab/dhis2/seed/reset.mjs --metadata                    # + métadonnées du labo
docker compose -f deploy/lab/dhis2/docker-compose.yml down -v      # tout, base comprise (volume supprimé)
```

## Métadonnées synthétiques

- **Unités d'organisation** (37) : racine `MG` « Madagascar (laboratoire synthétique) », les 22 régions et « Autres pays » du jeu de démonstration (`MG-BOENY`, `MG-AMORON-I-MANIA`…), ses 9 districts (`MG-MAHAJANGA-I`…), ses 4 points de suivi (`DEMO-MGJ-*`, sous Mahajanga I). **Codes identiques** à ceux de la démonstration : les correspondances se construisent par code.
- **Éléments de données** agrégés (4) : `entries`, `exits`, `observed`, `interviews` (codes = codes des indicateurs de démonstration), entiers positifs ou nuls, somme, zéro significatif, combinaison de catégories par défaut. Pas de catégorie propre : le connecteur envoie une valeur par indicateur, unité et période ; les ventilations de la démonstration (sexe, âge, transport) ne sont pas des `categoryOptionCombo` exportables aujourd'hui (à décider avec le ministère, `docs/runbooks/dhis2.md` §1).
- **Jeux de données** (2, mensuels, toutes unités sauf la racine) : `LAB_DS_FLOWS` ouvert (pas d'expiration) et `LAB_DS_LOCKED` dont les périodes expirent un jour après leur fin (test de la période verrouillée).
- **Compte de service** `mdp-lab-import` : rôle « MDP LAB - Import agrégé » (`F_DATAVALUE_ADD`, `F_DATAVALUE_DELETE` seulement), unité de saisie et de consultation `MG`, accès aux données des deux jeux par le groupe « MDP LAB - Service import » (partage `r-rw----`, rien de public). Son mot de passe n'est pas dans le dépôt : il vient de `DHIS2_LAB_SERVICE_PASSWORD`.
- **Identifiants FICTIFS** : `L` + 10 caractères tirés de SHA-256(`mdp-lab:<clé>`) (`labUid`, `seed/lib.mjs`). Reproductibles, propres au labo ; les tests ne les codent pas en dur, ils les relisent par code.
