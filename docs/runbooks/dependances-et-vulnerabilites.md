# Dépendances et vulnérabilités : l'audit bloquant de la CI

**Qui** : l'agent de développement (corrige ou excepte, en PR) ; Saturin (relit l'exception) ; Fabrice (accorde la fusion). **Quand** : à chaque PR dont le job « Dependency licenses » échoue sur l'étape *Audit production dependencies*, et à chaque alerte Dependabot haute ou critique.

Depuis novembre 2026 (audit externe, écart B7), `pnpm audit --prod --audit-level=high` **bloque** la fusion. L'étape écrit la sortie JSON de pnpm dans `audit.json` (joint à l'artefact `license-report` du run) et `scripts/audit-check.mjs` décide :

- un avis **haut** ou **critique** sur une dépendance de production, non excepté → échec ;
- une exception **expirée** → échec (même si l'avis n'a pas changé) ;
- sortie de pnpm illisible (registre injoignable, erreur pnpm) → échec, avec les premières lignes de la sortie ;
- les avis modérés et faibles sont lus mais n'arrêtent rien ; les exceptions qui ne correspondent plus à aucun avis sont listées « à retirer ».

Le résumé est sur la page du run (*Summary*). Les tests du script : `node --test scripts/audit-check.test.mjs` (exécutés aussi par la CI).

Autres contrôles de sécurité de la CI, dans ce même runbook : analyse des images (Trivy, §6), **détection de secrets** sur tout l'historique (gitleaks, bloquant, §7), **inventaire des composants** des images (SBOM CycloneDX, §8), analyse de configuration de `deploy/` (non bloquante, §9), couverture de Dependabot (§10).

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
- Les images Docker de base des services tiers (`postgis/postgis`, `edoburu/pgbouncer`, `gotenberg`) : épinglées dans `deploy/` et revues par Saturin à chaque mise à niveau (`docs/ops/production-deployment.md`). Les images de MDP (`web`, `worker`, `tools`), y compris leur base `node`, sont analysées par Trivy (§6).
- Les licences : job séparé `check-licenses.mjs` (ADR-0003).

## 6. Images Docker : Trivy

La CI analyse chaque image (`web`, `worker`, `tools`) avec Trivy (Apache-2.0, image `aquasec/trivy` épinglée dans `.github/workflows/ci.yml`) avant de la publier. Seules les vulnérabilités **corrigibles** comptent (`--ignore-unfixed`) :

- **CRITICAL** : le job échoue, l'image n'est pas publiée, rien n'est déployé ;
- **HIGH** : listées dans le résumé du job (onglet *Summary* de l'exécution), sans bloquer ; à traiter dans la semaine.

Corriger : le plus souvent, mettre à jour l'image de base (`deploy/docker/*.Dockerfile`, PR Dependabot « docker ») ou la dépendance npm en cause. Si la vulnérabilité n'est pas exploitable dans MDP ou qu'aucun correctif n'est publié pour l'image retenue, l'ajouter à `security/trivyignore` : une ligne par identifiant (`CVE-…`), précédée d'un commentaire (paquet, raison, décideur, date de revue). Revue des exceptions à chaque version publiée.

Vérifier en local : `docker build -f deploy/docker/web.Dockerfile --target runtime -t mdp-web:scan . && docker run --rm -v /var/run/docker.sock:/var/run/docker.sock aquasec/trivy:0.58.1 image --ignore-unfixed --severity HIGH,CRITICAL mdp-web:scan`.


## 7. Secrets dans le dépôt : gitleaks

Le job CI **« Secret detection (gitleaks) »** (`secrets`) analyse **tout l'historique git** (checkout `fetch-depth: 0`, toutes les références récupérées) avec gitleaks (MIT). Le binaire est une version **épinglée** (`GITLEAKS_VERSION` dans `.github/workflows/ci.yml`) dont la somme SHA-256 est vérifiée contre le fichier `gitleaks_<version>_checksums.txt` de la publication officielle avant toute exécution. Le job est **bloquant** : le job `docker` en dépend, donc une fuite = aucune image publiée, aucun déploiement. Les valeurs trouvées sont masquées (`--redact`) dans le journal et dans le résumé (règle, fichier, ligne, commit seulement).

Configuration : `.gitleaks.toml` à la racine. Elle reprend **toutes** les règles par défaut de gitleaks et n'ajoute qu'une liste d'autorisation sur la règle `generic-api-key`, valable seulement si **le chemin ET la valeur exacte** correspondent (`condition = "AND"`) : fichiers `.ts` d'un dossier `test/` sous `apps/`, et trois valeurs synthétiques ancrées (`pw-synthetic-NNNN`, `sk-route-synthetic-key-NNNNNNNN`, la `SECRET_KEY` fixe des tests d'intégration). La même valeur ailleurs, ou une autre valeur dans un fichier de test, reste signalée.

Vérifier en local (binaire téléchargé depuis la page des publications de gitleaks, somme vérifiée) :

```bash
gitleaks git --redact --config .gitleaks.toml .   # tout l'historique
gitleaks dir --redact --config .gitleaks.toml .   # l'arbre de travail, y compris les fichiers non commités
```

Vérification du 14 nov. 2026 (gitleaks 8.21.2) : 165 commits, « no leaks found » dans les deux modes ; un faux jeton au format AWS placé hors dépôt est bien détecté avec cette configuration, de même qu'une valeur synthétique hors d'un dossier `test/` et une valeur non listée dans un dossier `test/`.

### 7.1 Le job échoue : que faire

1. Lire le résumé du run : règle, fichier, ligne, commit. **Ne jamais recopier la valeur** dans une PR, un ticket ou une conversation.
2. **Vrai secret** (clé, mot de passe, jeton, adresse de ping, URL avec identifiants) : c'est un incident, appliquer §7.2 **avant** toute autre chose. Retirer le secret du code ne suffit pas : il reste dans l'historique et dans les clones.
3. **Faux positif** (valeur synthétique de test) : de préférence, réécrire la valeur pour qu'elle corresponde à un motif déjà autorisé (`pw-synthetic-0003`…). Sinon, ajouter à `.gitleaks.toml` un motif **ancré** (`^…$`) de la valeur exacte, avec le chemin le plus étroit possible et un commentaire (fichier, pourquoi c'est factice). Jamais de dossier entier, jamais de règle désactivée, jamais de `# gitleaks:allow` sur une vraie valeur. Saturin relit l'exception.
4. Ne jamais contourner autrement (pas de `continue-on-error`, pas de suppression du job).

### 7.2 Secret réellement exposé : rotation

Un secret poussé sur GitHub est **compromis**, même si la PR est fermée ou le commit retiré.

1. **Révoquer / changer** le secret chez son émetteur (Saturin pour le serveur ; Fabrice pour les comptes de service) : nouvelle valeur posée dans `deploy/.env` ou `deploy/backup.env` sur le serveur, puis `dc up -d <service>` (procédure `docs/runbooks/deploiement.md`). Exemples : `SECRET_KEY` (toutes les sessions sont invalidées, prévenir les utilisateurs), mot de passe PostgreSQL, clé KoBo, clé d'API d'IA, jetons des flux partenaires (révocation dans Administration › Flux de données validées), clés UptimeRobot / healthchecks.io, mot de passe SMTP.
2. **Vérifier** l'usage pendant la période d'exposition : journaux du service émetteur, journal d'audit de MDP.
3. **Retirer** le secret du code dans une PR normale (remplacé par une variable d'environnement documentée dans `.env.example`).
4. **Historique** : la réécriture de l'historique partagé est interdite par défaut (CLAUDE.md §5) ; une fois le secret révoqué, il n'a plus de valeur. Si Fabrice décide malgré tout une purge, Saturin la mène (outil de réécriture, poussée forcée coordonnée, demande à GitHub de purger les vues en cache) et tous les clones sont refaits. Tant que le commit reste dans l'historique, le job `secrets` échouera : ajouter dans `.gitleaks.toml` une section globale `[allowlist]` avec `commits = ["<sha complet>"]` limitée à ce commit, commentée « secret révoqué le AAAA-MM-JJ par … ».
5. Consigner l'incident (date, secret, durée d'exposition, rotation faite) dans une tâche ClickUp liste `00`.

## 8. Inventaire des composants (SBOM)

Chaque exécution du job « Image (…) » produit, avec la même image Trivy épinglée, une **SBOM CycloneDX** (JSON) de l'image construite : artefact `sbom-web`, `sbom-worker`, `sbom-tools` de l'exécution, **conservé 90 jours** (onglet *Summary* › *Artifacts*). Elle est produite avant l'analyse bloquante : elle existe même si une vulnérabilité critique arrête le job. Le résumé du job indique le nombre de composants.

Usages : répondre à « telle version de telle bibliothèque est-elle en production ? » (ouvrir la SBOM de l'exécution du commit déployé, chercher le paquet), fournir l'inventaire à l'OIM ou à un auditeur, réanalyser plus tard une image sans la reconstruire (`trivy sbom mdp-web.cdx.json`). Au-delà de 90 jours, l'inventaire d'une version publiée se régénère en analysant son image GHCR (`trivy image --format cyclonedx ghcr.io/…-web:sha-<commit>`).

## 9. Analyse de configuration (Trivy config)

Sur l'exécution `web` du job « Image (…) », `trivy config` analyse `deploy/` et écrit le résultat dans le résumé du job, **sans jamais bloquer**. Trivy n'a pas de contrôle intégré pour les fichiers Docker Compose : seuls les Dockerfiles (`deploy/docker/*.Dockerfile`) sont réellement contrôlés. Les constats sont revus par Saturin ; une correction passe par une PR normale.

## 10. Couverture de Dependabot

`.github/dependabot.yml` couvre trois écosystèmes, chaque lundi : `npm` (racine du monorepo), `docker` (`deploy/docker`, images de base `node` des Dockerfiles) et `github-actions`. Les images tierces de `deploy/docker-compose.prod.yml` (`postgis/postgis`, `edoburu/pgbouncer`, `gotenberg/gotenberg`) et du service PostGIS de la CI ne sont **pas** suivies par Dependabot (référencées via des variables `${…:-image:tag}`) : elles restent revues par Saturin (§5).
