# Préparer et valider l'export DHIS2

**Qui** : administrateur de la plateforme (cible, correspondances, essais à blanc) ; chef de projet ou analyste (lancement des envois) ; Fabrice avec l'OIM et le ministère (identifiants, périmètre, mise en service réelle, question ouverte Q11 du SRS). **Quand** : avant la première transmission vers une instance DHIS2 du ministère, puis à chaque changement d'indicateur ou d'unité. Exigences : R-DH-1 à R-DH-4, R-IO-1 à R-IO-5, R-VW-4. Contrat : `docs/api/integrations.md` (« Outbound export », « DHIS2 connector »).

Principe : la plateforme n'envoie que des **agrégats** (jamais une soumission), pour des lots aux **états exportables** (validé et publié par défaut), petits effectifs exclus, et commence toujours par un **essai à blanc** (`dry_run`) qui produit le document `dataValueSets` exact sans rien transmettre. L'envoi réel reste refusé tant que la cible n'est pas marquée *Transmission réelle activée* (`liveEnabled`).

## 1. Ce qu'il faut demander au ministère

| Élément | Pourquoi | Où il va dans la plateforme |
|---|---|---|
| **URL de l'instance** (de test d'abord, puis de production), en `https://` | cible des appels `POST /api/dataValueSets` et `GET /api/system/info` | `config.baseUrl` de la cible d'export |
| **Compte d'import** : utilisateur + mot de passe, ou **jeton d'accès personnel** (PAT) | authentification ; droits : *Import data values* sur le jeu de données visé, accès aux unités d'organisation concernées | `authType` (`basic` ou `token`), `username`, secret (chiffré, jamais renvoyé) |
| **Identifiants (`uid`, 11 caractères) des `dataElement`** pour chaque indicateur à transmettre, et le cas échéant du **`categoryOptionCombo`** (sexe, tranche d'âge) et de l'`attributeOptionCombo` | correspondance indicateur → élément DHIS2 | Correspondance des indicateurs de la cible (`targetElement`, `targetOptions`) |
| **Identifiants des `orgUnit`** pour chaque unité administrative (région, district) ou point de suivi qui recevra des valeurs | correspondance unité → unité d'organisation DHIS2 | `admin_units.dhis2_org_unit_id` (import du référentiel géographique, `docs/runbooks/import-referentiel-geo.md`) ou correspondance par cible (`unit-mappings`), qui l'emporte |
| **Type de période** attendu par le jeu de données (hebdomadaire, mensuel, trimestriel…) et son calendrier | format des identifiants de période (`2026W44`, `202611`, `2026Q4`, `20261102`) | `config.periodType` |
| **Jeu de données** (`dataSet` uid) si l'import doit lui être rattaché, et sa **période d'ouverture** (les périodes verrouillées sont refusées) | import rattaché, pas de conflit « period locked » | `config.dataSet` |
| **Stratégie d'import** acceptée (`CREATE_AND_UPDATE` par défaut : une période renvoyée met à jour, sans doublon, R-DH-4) | idempotence | `config.importStrategy` |
| Version de DHIS2 (2.38+ ou antérieure) | lecture du résumé d'import | rien à configurer : les deux formats sont lus |
| Contact technique pour lire les **conflits d'import** | validation | - |

Le ministère n'a rien à installer : la plateforme appelle l'API DHIS2 standard en HTTPS. Si l'instance n'est joignable que sur un réseau privé, le signaler à Saturin (`OUTBOUND_ALLOWED_PRIVATE_HOSTS`, ADR-0022).

## 2. Configurer la cible (sans instance)

1. **Administration › Export sortant** (administrateur). Créer la cible (`POST /api/integrations/export-targets`, l'écran ou l'API) : `kind: dhis2`, projet, `config: { baseUrl, authType, username?, periodType, dataSet?, importStrategy }`, `exportableStates` (laisser validé et publié). Tant que l'URL réelle est inconnue, une URL fictive en `https://` suffit pour les essais à blanc (rien n'est appelé).
2. **Correspondance des indicateurs** : une ligne par indicateur à transmettre : code de l'indicateur de la plateforme → `dataElement` ; `targetOptions.categoryOptionCombo` si besoin ; transformation (`integer: true` pour les comptes).
3. **Unités** : importer les `dhis2_org_unit_id` dans le référentiel géographique, ou saisir des correspondances par cible (`PUT /export-targets/:id/unit-mappings`). Une unité sans identifiant est **exclue** de l'envoi et comptée (`excluded.unit_not_mapped`) : rien n'est deviné.
4. Déclencheur : *À la demande* pour la phase de préparation.

## 3. Produire et télécharger l'essai à blanc

1. Dans la carte de la cible, saisir la période (libellé, début, fin : un mois ou une semaine entière selon `periodType`) et cliquer **Essai à blanc**. Le worker construit la charge en quelques secondes ; la ligne passe à l'état *Essai à blanc*.
2. **Télécharger le JSON** (bouton de la ligne, ou `GET /api/integrations/export-jobs/:id/payload?download=1`) : fichier `export-dry_run-<période>.json` de la forme

   ```json
   { "dataValues": [ { "dataElement": "DEentries01", "orgUnit": "OUxxxxxxxxx", "period": "202603", "value": "900", "categoryOptionCombo": "COCxxxxxxxx" } ] }
   ```

   Le résumé de la tâche indique le nombre de points et les exclusions par motif (`no_mapping`, `unit_not_mapped`, `suppressed` pour les petits effectifs, `state_not_exportable`, `no_value`, `target_conflict` quand deux valeurs tomberaient sur la même donnée DHIS2 : aucune n'est envoyée, corriger les correspondances), et `toRetract`, le nombre de valeurs déjà transmises qui seraient supprimées de DHIS2 (voir §5). L'empreinte SHA-256 de la charge est journalisée (`export.dry_run.request`, `export.job.complete`) et le téléchargement aussi (`export.payload.download`).
3. Transmettre le fichier au ministère pour **validation** : identifiants corrects, périodes au bon format, valeurs plausibles par rapport à leurs propres sources. Le ministère peut l'importer lui-même sur son instance de test avec `dryRun=true` (option standard de DHIS2) et renvoyer le résumé d'import.
4. Corriger les correspondances et recommencer jusqu'à un fichier accepté. Deux essais sur la même période avec les mêmes correspondances produisent la même charge (déterministe) : comparer les empreintes.

Test automatisé de référence sur le jeu de démonstration : `apps/worker/integrations/test/demo-dhis2-feed.test.ts` (charge construite sans réseau, périodes au format DHIS2, unités sans identifiant exclues, lots validés et publiés seulement).

## 4. Mise en service réelle

1. Renseigner l'URL réelle et le secret du compte d'import (changer d'origine oblige à ressaisir le secret, `422 credentials_required`). **Tester la connexion** (`POST /export-targets/:id/test` : `GET /api/system/info`, version de DHIS2 affichée).
2. Avec le ministère, choisir la première période, lancer un dernier essai à blanc, comparer son empreinte avec celle du fichier validé.
3. Fabrice active *Transmission réelle activée* (`liveEnabled`) : décision qui engage l'OIM (§8 de `CLAUDE.md`). Lancer **Envoyer maintenant** ; lire le résumé d'import (importés, mis à jour, ignorés, conflits). Un conflit met la tâche en *Partiel* ou *Échec* sans nouvelle tentative : corriger, puis *Réessayer* (nouvelle tâche, envoi complet).
4. Passer le déclencheur à *Planifié* (dernière période complète) ou *À la publication d'un lot validé* une fois deux envois manuels réussis. Le registre local (`export_ledger`) ne renvoie que les valeurs qui ont changé ; `force: true` renvoie tout.

## 5. Vérifications et limites

- **Succès strict** : une tâche n'est « réussie » que si DHIS2 répond explicitement `SUCCESS` (ou `OK`) et que ses compteurs couvrent toutes les valeurs envoyées. Tout autre cas (statut absent ou inconnu, `WARNING`, conflit, compteurs incomplets) donne *Partiel* ou *Échec* avec la raison ; rien n'est alors considéré comme transmis et l'envoi suivant recommence.
- **Valeurs retirées** : lors d'un export complet d'une période (sans filtre d'unités), les valeurs transmises auparavant que la plateforme ne produit plus (lot rouvert, enregistrement supprimé ou déplacé, cellule désormais masquée) sont **supprimées de DHIS2** (`importStrategy=DELETE`) après l'envoi des valeurs, si leur élément est toujours mis en correspondance. L'essai à blanc en annonce le nombre (`toRetract`). À valider avec le ministère sur l'instance de test **avant** la mise en service ; `retractRemoved: false` dans la configuration de la cible désactive ces suppressions.
- **Rattrapage** : en mode *Planifié*, chaque exécution met en file toutes les périodes complètes écoulées depuis l'exécution précédente (12 au plus), de la plus ancienne à la plus récente : un arrêt du worker ne laisse pas de trou.

- Seuls les états exportables du projet partent ; un état retiré de la liste après la mise en file est encore refusé à l'exécution (R-VW-4).
- Les petits effectifs (seuil `analytics.minCellSize` du projet, suppression secondaire) ne sont jamais transmis.
- Les redirections ne sont jamais suivies, les adresses privées sont refusées sauf liste blanche, le secret n'apparaît ni dans les charges, ni dans les journaux, ni dans l'audit (ADR-0022, R-NF-10).
- Le flux Power BI (`docs/runbooks/power-bi.md`) et DHIS2 lisent les mêmes agrégats : un chiffre validé est le même dans les deux canaux.
