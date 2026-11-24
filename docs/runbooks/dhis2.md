# Préparer et valider l'export DHIS2

**Qui** : administrateur de la plateforme (cible, correspondances, essais à blanc) ; chef de projet ou analyste (lancement des envois) ; Fabrice avec l'OIM et le ministère (identifiants, périmètre, mise en service réelle, question ouverte Q11 du SRS). **Quand** : avant la première transmission vers une instance DHIS2 du ministère, puis à chaque changement d'indicateur ou d'unité. Exigences : R-DH-1 à R-DH-4, R-IO-1 à R-IO-5, R-VW-4. Contrat : `docs/api/integrations.md` (« Outbound export », « DHIS2 connector »).

Principe : la plateforme n'envoie que des **agrégats** (jamais une soumission), pour des lots aux **états exportables** (validé et publié par défaut), petits effectifs exclus, et commence toujours par un **essai à blanc** (`dry_run`) qui produit le document `dataValueSets` exact sans rien transmettre. L'envoi réel reste refusé tant que la cible n'est pas marquée *Transmission réelle activée* (`liveEnabled`).

## 1. Ce qu'il faut demander au ministère

| Élément | Pourquoi | Où il va dans la plateforme |
|---|---|---|
| **URL de l'instance** (de test d'abord, puis de production), en `https://` | cible des appels `POST /api/dataValueSets` et `GET /api/system/info` | `config.baseUrl` de la cible d'export |
| **Compte d'import** : utilisateur + mot de passe, ou **jeton d'accès personnel** (PAT) | authentification ; droits : *Import data values* sur le jeu de données visé, accès aux unités d'organisation concernées | `authType` (`basic` ou `token`), `username` (**obligatoire** en `basic`), secret (chiffré, jamais renvoyé) |
| **Identifiants (`uid` : 11 caractères, une lettre en tête, lettres et chiffres seulement) des `dataElement`** pour chaque indicateur à transmettre, et le cas échéant du **`categoryOptionCombo`** (sexe, tranche d'âge) et de l'`attributeOptionCombo` | correspondance indicateur → élément DHIS2 | Correspondance des indicateurs de la cible (`targetElement`, `targetOptions`) |
| **Identifiants des `orgUnit`** pour chaque unité administrative (région, district) ou point de suivi qui recevra des valeurs | correspondance unité → unité d'organisation DHIS2 | `admin_units.dhis2_org_unit_id` (import du référentiel géographique, `docs/runbooks/import-referentiel-geo.md`) ou correspondance par cible (`unit-mappings`), qui l'emporte |
| **Type de période** attendu par le jeu de données (hebdomadaire, mensuel, trimestriel…) et son calendrier | format des identifiants de période (`2026W44`, `202611`, `2026Q4`, `20261102`) | `config.periodType` |
| **Jeu de données** (`dataSet` uid) si l'import doit lui être rattaché, et sa **période d'ouverture** (les périodes verrouillées sont refusées) | import rattaché, pas de conflit « period locked » | `config.dataSet` |
| **Stratégie d'import** : seule `CREATE_AND_UPDATE` est acceptée (une période renvoyée met à jour, sans doublon, R-DH-4 ; un nouvel essai après un délai dépassé reste sans effet de bord) | idempotence | `config.importStrategy` (toute autre valeur est refusée) |
| **Volume** : taille maximale d'une requête acceptée par l'instance (délai, mandataire) | découpage des envois | `config.maxValuesPerRequest` (5 000 par défaut) |
| Version de DHIS2 (2.38+ ou antérieure) | lecture du résumé d'import | rien à configurer : les deux formats sont lus |
| Contact technique pour lire les **conflits d'import** | validation | - |

Le ministère n'a rien à installer : la plateforme appelle l'API DHIS2 standard en HTTPS. Si l'instance n'est joignable que sur un réseau privé, le signaler à Saturin (`OUTBOUND_ALLOWED_PRIVATE_HOSTS`, ADR-0022).

## 2. Configurer la cible (sans instance)

1. **Administration › Export sortant** (administrateur). Créer la cible (`POST /api/integrations/export-targets`, l'écran ou l'API) : `kind: dhis2`, projet, `config: { baseUrl, authType, username (si basic), periodType, dataSet?, instance? }` (`instance` : `fictitious` pour des identifiants fictifs `FICT…`, `laboratory`, `national`), `exportableStates` (laisser validé et publié). Tant que l'URL réelle est inconnue, une URL fictive en `https://` suffit pour les essais à blanc (rien n'est appelé).
2. **Correspondance des indicateurs** : une ligne par indicateur à transmettre : code de l'indicateur de la plateforme → `dataElement` ; `targetOptions.categoryOptionCombo` / `attributeOptionCombo` si besoin (aucune autre clé n'est acceptée) ; transformation (`integer: true` pour les comptes). Un identifiant mal formé est refusé à l'enregistrement (`422 invalid_mapping`, la ligne et le champ sont indiqués).
3. **Unités** : importer les `dhis2_org_unit_id` dans le référentiel géographique, ou saisir des correspondances par cible (`PUT /export-targets/:id/unit-mappings`, identifiants contrôlés). Une unité sans identifiant est **exclue** de l'envoi et comptée (`excluded.unit_not_mapped`) : rien n'est deviné.
4. Déclencheur : *À la demande* pour la phase de préparation. En *Planifié*, le type de période de la planification doit être celui de la cible (`422 schedule_period_mismatch`).
5. **Suppressions dans DHIS2** : désactivées par défaut (`retractRemoved: false`). Ne les activer qu'après la décision EXT-08, en renseignant `retractDecisionRef` (référence de la décision) ; sans référence, un envoi qui supprimerait des valeurs est refusé par le préflight (P-OFF-13).

## 2 bis. Préflight hors ligne (avant tout envoi)

Le worker exécute, avant chaque envoi et à chaque essai à blanc, les contrôles hors ligne du catalogue `docs/mission-dhis2/dhis2/preflight.md` (aucun appel réseau). Résultat dans `summary.preflight` de la tâche (contrat : `docs/api/integrations.md`, « Offline preflight »).

| Sévérité | Effet |
|---|---|
| Bloquant | l'**envoi réel** est refusé (tâche *Refusé*, « Preflight: n blocking check(s) (codes): nothing was sent ») ; l'essai à blanc liste le contrôle |
| Avertissement / information | l'envoi reste possible ; le contrôle est conservé dans le résumé de la tâche |

Contrôles bloquants les plus fréquents et correction :

- **P-OFF-03** identifiant mal formé (correspondance enregistrée avant le contrôle, `dhis2_org_unit_id` du référentiel) : corriger la correspondance ou le référentiel.
- **P-OFF-05** deux valeurs sur la même donnée DHIS2 : corriger les correspondances.
- **P-OFF-09** transmission réelle non activée : normal tant que la cible n'est pas validée.
- **P-OFF-13** suppression en attente sans décision EXT-08 : poser `retractRemoved: false`, ou renseigner `retractDecisionRef` après décision.
- **P-OFF-20** identifiants fictifs `FICT…` vers une cible qui n'est pas `instance: fictitious`.
- Configuration enregistrée devenue invalide (stratégie `CREATE`/`UPDATE`, `basic` sans utilisateur, `dataSet` mal formé) : la tâche est refusée, l'API répond `422 invalid_config` ; corriger la configuration.

Un préflight réussi ne prouve ni les droits d'écriture, ni l'affectation des unités au jeu de données, ni l'ouverture de la période : ces contrôles **en ligne** (P-ON-xx) ne sont pas encore implémentés.

## 3. Produire et télécharger l'essai à blanc

1. Dans la carte de la cible, saisir la période (libellé, début, fin : **exactement** une période du type de la cible, par exemple une semaine du lundi au dimanche, un mois du 1er au dernier jour ; sinon `422 period_mismatch_target`) et cliquer **Essai à blanc**. Le worker construit la charge en quelques secondes ; la ligne passe à l'état *Essai à blanc*.
2. **Télécharger le JSON** (bouton de la ligne, ou `GET /api/integrations/export-jobs/:id/payload?download=1`) : fichier `export-dry_run-<période>.json` de la forme

   ```json
   { "dataValues": [ { "dataElement": "DEentries01", "orgUnit": "OUxxxxxxxxx", "period": "202603", "value": "900", "categoryOptionCombo": "COCxxxxxxxx" } ] }
   ```

   Le résumé de la tâche indique le nombre de points et les exclusions par motif (`no_mapping`, `unit_not_mapped`, `suppressed` pour les petits effectifs, `state_not_exportable`, `no_value`, `target_conflict` quand deux valeurs tomberaient sur la même donnée DHIS2 : aucune n'est envoyée, corriger les correspondances), et `toRetract`, le nombre de valeurs déjà transmises qui seraient supprimées de DHIS2 (voir §5). Il contient aussi le **préflight hors ligne** (`summary.preflight` : liste des contrôles P-OFF-xx avec leur sévérité ; voir §2 bis). L'empreinte SHA-256 de la charge est journalisée (`export.dry_run.request`, `export.job.complete`) et le téléchargement aussi (`export.payload.download`).
3. Transmettre le fichier au ministère pour **validation** : identifiants corrects, périodes au bon format, valeurs plausibles par rapport à leurs propres sources. Le ministère peut l'importer lui-même sur son instance de test avec `dryRun=true` (option standard de DHIS2) et renvoyer le résumé d'import.
4. Corriger les correspondances et recommencer jusqu'à un fichier accepté. Deux essais sur la même période avec les mêmes correspondances produisent la même charge (déterministe) : comparer les empreintes.

Test automatisé de référence sur le jeu de démonstration : `apps/worker/integrations/test/demo-dhis2-feed.test.ts` (charge construite sans réseau, périodes au format DHIS2, unités sans identifiant exclues, lots validés et publiés seulement).

## 4. Mise en service réelle

1. Renseigner l'URL réelle et le secret du compte d'import (changer d'origine oblige à ressaisir le secret, `422 credentials_required`). **Tester la connexion** (`POST /export-targets/:id/test` : `GET /api/system/info`, version de DHIS2 affichée).
2. Avec le ministère, choisir la première période, lancer un dernier essai à blanc, comparer son empreinte avec celle du fichier validé.
3. Fabrice active *Transmission réelle activée* (`liveEnabled`) : décision qui engage l'OIM (§8 de `CLAUDE.md`). Lancer **Envoyer maintenant** ; lire le résumé d'import (importés, mis à jour, ignorés, conflits). Un conflit met la tâche en *Partiel* ou *Échec* sans nouvelle tentative : corriger, puis *Réessayer* (nouvelle tâche, envoi complet).
4. Passer le déclencheur à *Planifié* (dernière période complète) ou *À la publication d'un lot validé* une fois deux envois manuels réussis. Le registre local (`export_ledger`) ne renvoie que les valeurs qui ont changé ; `force: true` renvoie tout.

## 5. Vérifications et limites

- **Succès strict** : une tâche n'est « réussie » que si DHIS2 répond explicitement `SUCCESS` (ou `OK`) et que ses compteurs couvrent toutes les valeurs envoyées. Tout autre cas (statut absent ou inconnu, `WARNING`, conflit, réponse 409, compteurs incomplets) donne *Partiel* ou *Échec* avec la raison ; rien n'est alors considéré comme transmis et l'envoi suivant recommence.
- **Valeurs ignorées** : DHIS2 « ignore » une valeur identique à celle qu'il a déjà, mais peut aussi ignorer une valeur qu'il ne peut pas enregistrer. Une valeur ignorée n'est tenue pour transmise que si elle s'explique (même valeur déjà au registre, ou nouvel essai d'un envoi dont le résultat était inconnu : reprise automatique ou bouton *Réessayer*). Sinon la tâche est *Partiel* avec « n value(s) ignored by DHIS2 without a conflict… » (`summary.ignoredUnexplained`) : **vérifier ces valeurs dans DHIS2**, puis *Réessayer*, qui les enregistre comme transmises. Tant que personne ne réessaie, chaque export de la période renvoie les valeurs (sans effet de bord) et reste *Partiel*.
- **Gros envois** : au-delà de `maxValuesPerRequest` valeurs (5 000 par défaut), l'envoi est découpé en plusieurs requêtes ; le résumé additionne les compteurs et liste chaque requête (`summary.requests`) ; l'erreur nomme la première requête en échec.
- **Authentification** : une redirection vers la page de connexion de DHIS2 est signalée « Authentication refused by DHIS2 » (identifiants ou jeton refusés, compte expiré), sans nouvelle tentative ; toute autre redirection demande de configurer l'URL finale.
- **Valeurs retirées** : **désactivé par défaut** (`retractRemoved: false`). Une fois activé (avec `retractDecisionRef`), lors d'un export complet d'une période (sans filtre d'unités), les valeurs transmises auparavant que la plateforme ne produit plus (lot rouvert, enregistrement supprimé ou déplacé, cellule désormais masquée) sont **supprimées de DHIS2** (`importStrategy=DELETE`) après l'envoi des valeurs, si leur élément est toujours mis en correspondance. L'essai à blanc en annonce le nombre (`toRetract`). À valider avec le ministère sur l'instance de test **avant** toute activation (EXT-08).
- **Limites connues** (correctifs qui exigent une migration, confiés à data-core) : le registre local n'est pas lié à l'instance (changer `baseUrl` de l'instance de test vers l'instance nationale fait sauter les valeurs inchangées : AUD-03) ; une cible « tous projets » ne détecte pas deux projets écrivant la même donnée (AUD-04, avertissement P-OFF-17) ; deux tâches de portées différentes sur une même cible ne sont pas sérialisées (AUD-17). En attendant : une cible par projet et par instance, jamais de changement d'URL vers l'instance nationale sur une cible déjà utilisée.
- **Rattrapage** : en mode *Planifié*, chaque exécution met en file toutes les périodes complètes écoulées depuis l'exécution précédente (12 au plus), de la plus ancienne à la plus récente : un arrêt du worker ne laisse pas de trou.

- Seuls les états exportables du projet partent ; un état retiré de la liste après la mise en file est encore refusé à l'exécution (R-VW-4).
- Les petits effectifs (seuil `analytics.minCellSize` du projet, suppression secondaire) ne sont jamais transmis.
- Les redirections ne sont jamais suivies, les adresses privées sont refusées sauf liste blanche, le secret n'apparaît ni dans les charges, ni dans les journaux, ni dans l'audit (ADR-0022, R-NF-10).
- Le flux Power BI (`docs/runbooks/power-bi.md`) et DHIS2 lisent les mêmes agrégats : un chiffre validé est le même dans les deux canaux.

## 6. Laboratoire DHIS2 et niveaux de preuve

Trois niveaux de test, qui ne prouvent pas la même chose. Un résultat se cite **toujours avec son niveau**.

| Niveau | Où | Ce qui est prouvé | Ce qui n'est PAS prouvé |
|---|---|---|---|
| **Faux serveur** (« mock ») | `apps/worker/integrations/test/fake-dhis2.ts`, `export.test.ts`, `demo-dhis2-feed.test.ts` ; CI ordinaire de chaque PR | logique de la plateforme : correspondances, exclusions, petits effectifs, registre local, rejeu, lecture stricte du résumé d'import, reprises 5xx/réseau, refus 401, suppressions demandées | que DHIS2 accepte réellement la charge, ses codes de conflit, ses règles de verrouillage, de partage et de droits |
| **Laboratoire** (« lab ») | `deploy/lab/dhis2/` (image officielle `dhis2/core` épinglée, métadonnées **synthétiques**, identifiants **fictifs**) ; tests `apps/worker/integrations/test/lab/` ; workflow manuel « DHIS2 lab (manual) » | sur une vraie instance DHIS2 de la version épinglée : connexion avec un compte à droits minimaux, essai à blanc validé par DHIS2 (`dryRun=true`), envoi réel puis **relecture** (`GET /api/dataValueSets`), rejeu sans doublon, mise à jour d'une valeur modifiée, **rétractation** (`importStrategy=DELETE`), rejet d'un élément inconnu (partiel ou échec, jamais réussi), période verrouillée refusée, mauvais secret (401) | les identifiants, droits, version, calendrier, verrouillages et règles de validation **du ministère** ; le réseau réel (TLS, proxy, pare-feu) ; les volumes réels |
| **National** | instance de test puis de production du ministère | la mise en service (§4) | - ; **aucun test automatisé ne l'atteint** : décision et accès Fabrice/OIM/ministère, envoi réel activé par Fabrice seulement |

### Lancer une campagne « lab »

1. GitHub › Actions › **DHIS2 lab (manual)** › *Run workflow* (branche voulue ; champ facultatif pour une autre image `dhis2/core:<tag>`). Déclenchement **manuel uniquement** (minutes de CI facturées, décision de la DG) ; compter 15 à 25 minutes.
2. Le job démarre le labo sur le runner (port `127.0.0.1` seulement, mots de passe aléatoires masqués, valables pour ce seul run), attend la santé (15 min au plus), importe les métadonnées **deux fois** (la seconde ne doit rien créer), applique les migrations de la plateforme, puis lance `vitest run test/lab` : le fichier de test charge lui-même le jeu de démonstration dans la base de test (après la remise à zéro des tests d'intégration).
3. Résultat : résumé du job (tests réussis/en échec, version DHIS2, commit, preuves par scénario) et artefact `dhis2-lab-evidence-<run>` (rapport vitest JSON, `evidence.json` sans secret ni charge, journaux du seed, fin du journal DHIS2). **Seul ce résultat fait foi** : un run absent ou rouge ne se décrit jamais comme vert. Reporter le lien du run, le commit et la version dans la PR ou le dossier de preuves.
4. Un échec n'est pas forcément un défaut de la plateforme : le labo sert justement à découvrir le comportement réel de DHIS2 (codes de conflit, verrouillage, droits). Lire le scénario dans `evidence.json` et le journal avant de corriger.

En local (machine de développement avec Docker, ≈ 4 Go de RAM libres) : `deploy/lab/dhis2/README.md`. Sans `DHIS2_LAB_URL`, les tests « lab » sont ignorés avec un message.

Limites connues : la version épinglée (`dhis2/core:2.41.1`) n'est pas forcément celle du ministère (à demander, §1) ; le labo ne crée pas de catégories de ventilation (le connecteur n'en exporte pas aujourd'hui) ; les identifiants du labo sont fictifs et ne doivent jamais être recopiés dans une cible réelle.
