# MDP–DHIS2 — Options d'hébergement du laboratoire DHIS2 (MDH-03)

- Auteur : agent `solution-architect` — 14 nov. 2026 — base lue `feature/mdh-passe-1`, commit `b1cf1b0`
- Statut : **analyse comparative et recommandation**, aucune décision. Le choix, la dépense éventuelle et tout serveur reviennent à la Direction CBC (CLAUDE.md §8) ; toute machine serveur est exploitée par **Saturin** ; la mise en œuvre est la tâche de `devops-sre` (MDH-03) en PR revue par Saturin.
- Périmètre : un DHIS2 **isolé, à données exclusivement synthétiques**, pour tester le connecteur existant (`apps/worker/integrations/src/export/connectors/dhis2.ts`) et préparer le golden path MDH-07. **Ce document ne traite pas de la production** ni de l'instance nationale.

## 1. Besoins du laboratoire (dérivés du code et du BOARD)

| Besoin | Pourquoi | Source |
|---|---|---|
| `POST /api/dataValueSets` (CREATE_AND_UPDATE, DELETE, `dryRun`) et `GET /api/system/info` | Seuls appels du connecteur actuel | `dhis2.ts:133-188` |
| Métadonnées **créées par nous** : dataElements, categoryCombos, dataSet, orgUnits fictives, périodes ouvertes/fermées | Rejouer S3, S7, S8 de `scenarios-panne.md` | MDH-02, MDH-06 |
| Plusieurs versions (au moins 2.38 et la dernière stable) | Les deux formats de réponse lus par `parseImportSummary` (`dhis2.ts:62-73`) | HLD §9 |
| Réinitialisation rapide à un état connu | Tests reproductibles, preuves datées (MDH-07) | BOARD MDH-03 |
| Aucun secret ni donnée réelle | CLAUDE.md §4.2, TEAM.md | — |
| Joignable par une instance MDP **de développement** | La garde sortante refuse les adresses privées et `http` sauf `OUTBOUND_ALLOWED_PRIVATE_HOSTS` / `ALLOW_INSECURE_OUTBOUND=true` (`packages/db/src/outbound.ts`) : ces deux réglages sont réservés au poste local et à la CI, **jamais** au serveur de démonstration | ADR-0022 |

## 2. Licences (vérification)

| Composant | Licence | Vérification | Commentaire |
|---|---|---|---|
| **DHIS2 core** (`dhis2/dhis2-core`, images `dhis2/core`) | **BSD-3-Clause** | Confirmé le 14 nov. 2026 sur la page du dépôt [github.com/dhis2/dhis2-core](https://github.com/dhis2/dhis2-core) (« released under the BSD 3-Clause license ») ; texte de référence [SPDX BSD-3-Clause](https://spdx.org/licenses/BSD-3-Clause.html) | Permissive, compatible ADR-0003 |
| Apache Tomcat (serveur d'application de l'image) | Apache-2.0 | Connaissance générale, à confirmer par l'inventaire de l'image (`docker image inspect`, SBOM) en MDH-03 | Permissive |
| JRE OpenJDK embarqué dans l'image | GPL-2.0 **avec Classpath Exception** | Connaissance générale, distribution exacte à confirmer par l'inventaire de l'image | Non lié au code MDP ; voir point d'attention ci-dessous |
| PostgreSQL | PostgreSQL License (type BSD/MIT) | Connaissance générale | Permissive |
| **PostGIS** (extension requise par DHIS2 pour la géométrie, à reconfirmer dans la doc d'installation de la version retenue) | **GPL-2.0-or-later** | Connaissance générale | Déjà présent dans MDP : image `postgis/postgis:16-3.4` en production et en CI (`deploy/docker-compose.prod.yml`, `.github/workflows/ci.yml`) |

**Point d'attention licences (à arbitrer par la Direction, pas par cet agent).** ADR-0003 vise les **dépendances de production du code MDP** (contrôle CI sur les paquets npm). Un DHIS2 de laboratoire n'est ni une dépendance de MDP ni un livrable distribué au client : c'est un outil de test séparé, comme l'image PostGIS déjà utilisée en service distinct. Ce document **ne propose aucun composant GPL/AGPL supplémentaire** : les deux éléments à copyleft cités (PostGIS, JRE OpenJDK) sont imposés par DHIS2 lui-même et ne sont ni modifiés ni liés au code MDP. Il est néanmoins recommandé que Fabrice **acte explicitement** cette lecture (une ligne dans le CR de décision MDH-03) pour éviter toute ambiguïté avec CLAUDE.md §4.3. Aucun outil de supervision AGPL (Grafana) ni stockage MinIO ne doit être ajouté au laboratoire.

Les données d'exemple publiques de DHIS2 (base « Sierra Leone » proposée dans le tutoriel Docker, [developers.dhis2.org](https://developers.dhis2.org/docs/tutorials/dhis2-docker)) sont des données de démonstration ; leurs conditions d'usage sont à vérifier avant tout usage autre que le test local. Recommandation : partir d'une **base vide** et d'un jeu de métadonnées **synthétique produit par le programme** (UID fictifs, orgUnits « Région Test A »), pour qu'aucun identifiant ne puisse être confondu avec ceux du ministère (DECISIONS.md EXT-06).

## 3. Ressources (ordres de grandeur, à mesurer)

La documentation officielle des prérequis ne fixe ni RAM ni CPU : elle indique que les besoins dépendent de la taille de la base et recommande des SSD rapides ([docs.dhis2.org, Requirements](https://docs.dhis2.org/ar/manage/hosting/requirements.html)). Les chiffres ci-dessous sont des **hypothèses de planification** pour une base vide ou petite, à remplacer par les mesures de MDH-03 (devops-sre) :

| Élément | Hypothèse pour un laboratoire mono-utilisateur | Remarque |
|---|---|---|
| RAM | 4 Go réservés au minimum pour DHIS2 + PostgreSQL ; 8 Go confortables ; davantage si une base de démonstration volumineuse est chargée | La JVM DHIS2 est le poste dominant ; fixer `mem_limit` et la taille du tas Java |
| CPU | 2 vCPU minimum, 4 recommandés (démarrage et tables d'analyse) | Le premier démarrage (migrations Flyway) est long |
| Disque | 10–20 Go SSD pour une base vide + images ; plus avec une base de démonstration | Volume nommé dédié, jamais un volume partagé avec MDP |
| Réseau | Aucune exposition publique nécessaire | Accès local ou réseau privé de la VM, tunnel SSH si besoin |

Sur le **serveur partagé de démonstration** (mémoire contrainte : `WORKER_MEM_LIMIT` 256 Mo par défaut, ADR-0007), un DHIS2 consommerait l'essentiel de la marge : **à exclure**.

## 4. Options comparées

### Option A — Image Docker officielle `dhis2/core` + PostgreSQL/PostGIS, sur poste développeur ou VM de test isolée

- **Description** : Compose dédié (fichier séparé, jamais dans `deploy/docker-compose.prod.yml`), image `dhis2/core` à **étiquette de version figée** (le dépôt indique que `dhis2/core` contient les versions publiées, stables et non reconstruites ; `core-dev`/`core-canary` sont réécrites plusieurs fois par jour et donc **à proscrire** pour la reproductibilité), base PostgreSQL + PostGIS, volume nommé, script d'amorçage des métadonnées synthétiques via l'API, script de réinitialisation (suppression du volume + réamorçage).
- **Licence** : BSD-3-Clause (DHIS2) ; voir §2 pour JRE et PostGIS.
- **Ressources** : §3 ; un poste à 16 Go de RAM convient ; une VM de test à 8 Go est un minimum confortable.
- **Reproductibilité** : **élevée** — version figée, métadonnées en code, remise à zéro scriptée, plusieurs versions en parallèle (deux Compose, deux ports).
- **Coût** : nul sur poste ; une VM de test est un **coût récurrent** → décision Fabrice (CLAUDE.md §8).
- **Risques** : consommation mémoire ; dérive si l'étiquette n'est pas figée ; tentation d'exposer l'instance sur Internet (interdit sans Saturin) ; usage de `ALLOW_INSECURE_OUTBOUND`/`OUTBOUND_ALLOWED_PRIVATE_HOSTS` hors poste local (interdit) ; identifiants d'administration par défaut à changer même en local.
- **Qui l'exploite** : sur poste, le développeur (devops-sre/integration-qa pour la procédure) ; **toute VM ou serveur : Saturin**, après accord de la Direction.
- **Compatibilité MDP** : tests depuis un MDP **local** (`pnpm dev`) ; la CI GitHub pourrait à terme démarrer DHIS2 en service, mais le temps de démarrage et la mémoire des exécuteurs sont à mesurer avant de le proposer (Saturin, `.github/`).

### Option B — `play.dhis2.org` (instances publiques de démonstration)

- **Description** : instances publiques maintenues par l'équipe DHIS2, une par version, avec identifiants de démonstration partagés.
- **Licence** : sans objet (service tiers) ; conditions d'usage du site à respecter.
- **Ressources** : aucune côté CBC.
- **Reproductibilité** : **faible** — base réinitialisée périodiquement, partagée avec tout le monde ; des utilisateurs tiers modifient les métadonnées et parfois les identifiants (cas signalés sur [community.dhis2.org](https://community.dhis2.org/t/someone-on-play-instances-changed-the-admin-district-credentials/60174)) ; pas de contrôle des périodes verrouillées ni des affectations.
- **Coût** : nul.
- **Risques** : **public** — tout ce qui y est envoyé est visible par des inconnus ; **ne jamais y envoyer de données réelles, ni même de libellés ou codes OIM/ministère** ; MDP devrait appeler un hôte Internet tiers depuis un environnement CBC (journaux, secrets de démonstration) ; indisponibilités imprévisibles ; aucune preuve opposable pour une recette.
- **Qui l'exploite** : personne côté CBC.
- **Usage acceptable** : exploration manuelle de l'interface et de l'API par le `dhis2-specialist` (format de réponse d'une version, écrans de métadonnées), **sans** connecteur MDP, **sans** données du programme. À exclure des preuves MDH-07.

### Option C — Instance de test fournie par le ministère (EXT-05)

- **Description** : instance hors production du ministère, avec ses vraies métadonnées et un compte de service.
- **Licence** : sans objet pour CBC.
- **Ressources** : aucune côté CBC.
- **Reproductibilité** : **moyenne à faible** — dépend du ministère (rafraîchissements, droits, disponibilité) ; pas de remise à zéro à la demande.
- **Coût** : nul pour CBC ; coût d'organisation (demandes, délais).
- **Risques** : instance souvent **copie de la production** → peut contenir des données réelles : n'y envoyer que des valeurs synthétiques **explicitement autorisées** par le point focal ; identifiants nationaux à ne jamais publier (DECISIONS.md EXT-05) ; adresse privée probable (VPN) → `OUTBOUND_ALLOWED_PRIVATE_HOSTS` sur le serveur, réglage de **Saturin** ; suppressions (`DELETE`) à désactiver (S11, ADR-P01) ; disponibilité incertaine (EXT-05, EXT-11 non confirmés).
- **Qui l'exploite** : le ministère ; côté MDP, la configuration de cible relève de l'administrateur de la plateforme, l'accès réseau du serveur de Saturin, l'accord de la Direction et de l'OIM.
- **Usage** : **recette d'intégration** finale (UID réels, droits réels, périodes réelles) — indispensable avant tout pilote, mais **après** le laboratoire.

## 5. Synthèse

| Critère | A — Docker isolé | B — play.dhis2.org | C — test ministère |
|---|---|---|---|
| Licence | BSD-3-Clause (+ JRE/PostGIS imposés, §2) | sans objet | sans objet |
| Données | synthétiques maîtrisées | publiques, partagées | potentiellement réelles |
| Reproductibilité | élevée | faible | moyenne/faible |
| Scénarios de panne rejouables | tous (S1–S12) | quasi aucun | limités et risqués |
| Coût CBC | nul (poste) / récurrent (VM) | nul | nul (temps) |
| Exploitation | développeur (poste) / Saturin (VM) | — | ministère + Saturin (réseau) |
| Disponible maintenant | oui | oui | non (EXT-05) |
| Valeur de preuve pour MDH-07 | oui (lab, daté, commit) | non | oui (intégration) |

## 6. Recommandation (sans décider de la production)

1. **Retenir l'option A comme laboratoire de référence** pour MDH-03/MDH-07 : Compose dédié hors `deploy/`, image `dhis2/core` à version figée (au moins deux versions : 2.38.x et la dernière stable publiée), base vide + métadonnées synthétiques versionnées, script de réinitialisation, `liveEnabled` activé **uniquement** sur la cible de laboratoire, `retractRemoved: false` par défaut (EXT-08), démarrage d'abord **sur poste** (coût nul, aucun serveur).
2. Ne passer à une **VM de test** que si plusieurs personnes doivent partager le laboratoire ; dans ce cas : décision de dépense de Fabrice, VM distincte du serveur de démonstration, non exposée publiquement, exploitée par **Saturin**.
3. Utiliser **B** uniquement pour l'exploration manuelle par le dhis2-specialist, jamais avec MDP ni données du programme.
4. Préparer **C** comme étape suivante (recette d'intégration) : la demande d'accès, la liste des autorités minimales et la politique de suppression figurent dans `DECISIONS.md` (EXT-05, EXT-06, EXT-08) et le `MEETING-PACK.md`.
5. Faire acter par Fabrice la lecture licences du §2 (outil de test séparé, aucune intégration au code MDP).

Critères de « terminé » de MDH-03 rappelés (BOARD) : démarrage documenté, contrôle de santé (`GET /api/system/info`), jeu importable, remise à zéro, limites de ressources mesurées, licences vérifiées par l'inventaire de l'image.
