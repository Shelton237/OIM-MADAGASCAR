# Console DHIS2 — microcopie FR / EN

Révision du 14 novembre 2026, agent `ux-product-designer`. Textes **nouveaux** des parcours de `parcours.md`. Destination : `apps/web/messages/parts/admin.fr.json` et `admin.en.json`, sous l'espace existant `adm.export` (mise en œuvre par `frontend`).

Règles appliquées (CLAUDE.md §4 règle 4) :

- mêmes clés et mêmes variables ICU en FR et en EN ;
- aucune branche ICU ne commence par un mot : les pluriels commencent par `#` (`one {# valeur} other {# valeurs}`), aucun `=0 {…}` ; le cas « zéro » est traité par une clé distincte ou par l'écran ;
- pas d'apostrophe immédiatement avant une accolade (`'` + `{` est un échappement ICU) ;
- les messages d'origine DHIS2 et les UID ne sont jamais traduits ;
- les clés existantes réutilisées telles quelles ne sont pas répétées (`adm.export.dryRun`, `jobStatus.*`, `mode.*`, `triggerOption.*`, `kindName.*`, `retry`, `downloadPayload`…), sauf `adm.export.secretSaved` dont la variable change (voir §12).

## 1. Liste des cibles

| Clé | FR | EN |
|---|---|---|
| `adm.export.list.new` | Nouvelle cible | New target |
| `adm.export.list.open` | Ouvrir | Open |
| `adm.export.list.openLabel` | Ouvrir la cible {target} | Open target {target} |
| `adm.export.list.mappingCount` | {count, plural, one {# indicateur mappé} other {# indicateurs mappés}} | {count, plural, one {# indicator mapped} other {# indicators mapped}} |
| `adm.export.list.unitsSeeTarget` | Unités : voir la fiche | Units: see the target |
| `adm.export.list.lastJob` | Dernier échange : {mode} · {period} · {status} · {when} | Last exchange: {mode} · {period} · {status} · {when} |
| `adm.export.list.noJobYet` | Aucun échange pour l'instant | No exchange yet |
| `adm.export.list.liveClosed` | Envois réels fermés | Live sending closed |
| `adm.export.list.liveOpen` | Envois réels ouverts | Live sending open |
| `adm.export.list.emptyAdmin` | Aucune cible d'export configurée. | No export target configured. |
| `adm.export.list.emptyAdminAction` | Configurer une première cible | Set up a first target |
| `adm.export.list.emptyUser` | Aucune cible n'est disponible pour vos projets. Contactez un administrateur. | No target is available for your projects. Contact an administrator. |

## 2. Onglets de la fiche

| Clé | FR | EN |
|---|---|---|
| `adm.export.tab.connection` | Connexion | Connection |
| `adm.export.tab.mappings` | Correspondances | Mappings |
| `adm.export.tab.preflight` | Prévalidation | Pre-check |
| `adm.export.tab.jobs` | Échanges | Exchanges |
| `adm.export.tab.label` | Sections de la cible {target} | Sections of target {target} |
| `adm.export.readOnlyNote` | Lecture seule : la configuration est gérée par un administrateur. | Read only: the configuration is managed by an administrator. |

## 3. Assistant de connexion (parcours A)

| Clé | FR | EN |
|---|---|---|
| `adm.export.wizard.title` | Nouvelle cible d'export | New export target |
| `adm.export.wizard.stepOf` | Étape {step} sur {total} | Step {step} of {total} |
| `adm.export.wizard.stepsLabel` | Étapes de la configuration | Setup steps |
| `adm.export.wizard.step.identity` | Identification | Identification |
| `adm.export.wizard.step.address` | Adresse et période | Address and period |
| `adm.export.wizard.step.auth` | Authentification | Authentication |
| `adm.export.wizard.step.review` | Vérification | Review |
| `adm.export.wizard.next` | Suivant | Next |
| `adm.export.wizard.previous` | Précédent | Previous |
| `adm.export.wizard.saveAndTest` | Enregistrer et tester | Save and test |
| `adm.export.wizard.saving` | Enregistrement… | Saving… |
| `adm.export.wizard.closeKeepDisabled` | Fermer, garder désactivée | Close, keep disabled |
| `adm.export.wizard.activate` | Activer la cible | Enable the target |
| `adm.export.wizard.draftNote` | La cible est enregistrée désactivée, sans envoi réel, le temps de la tester. | The target is saved disabled, with no live sending, while it is tested. |
| `adm.export.field.name` | Nom de la cible | Target name |
| `adm.export.field.nameHelp` | Nom affiché dans la console et le journal, par exemple « Labo DHIS2 ». | Name shown in the console and the log, for example "DHIS2 lab". |
| `adm.export.field.kind` | Type de cible | Target type |
| `adm.export.field.project` | Projet | Project |
| `adm.export.field.projectAll` | Tous les projets du pays | All projects of the country |
| `adm.export.field.baseUrl` | Adresse de l'instance DHIS2 | DHIS2 instance address |
| `adm.export.field.baseUrlHelp` | Adresse https de la racine, sans « /api » ni identifiant. | Root https address, without "/api" or credentials. |
| `adm.export.field.periodType` | Type de période | Period type |
| `adm.export.field.periodTypeHelp` | Détermine les périodes DHIS2 produites, par exemple {example}. | Sets the DHIS2 periods produced, for example {example}. |
| `adm.export.periodType.daily` | Quotidien | Daily |
| `adm.export.periodType.weekly` | Hebdomadaire | Weekly |
| `adm.export.periodType.monthly` | Mensuel | Monthly |
| `adm.export.periodType.quarterly` | Trimestriel | Quarterly |
| `adm.export.periodType.yearly` | Annuel | Yearly |
| `adm.export.field.dataSet` | Ensemble de données (UID, facultatif) | Data set (UID, optional) |
| `adm.export.advanced` | Paramètres avancés | Advanced settings |
| `adm.export.field.timeout` | Délai d'attente (secondes) | Timeout (seconds) |
| `adm.export.field.importStrategy` | Stratégie d'import | Import strategy |
| `adm.export.importStrategy.CREATE_AND_UPDATE` | Créer et mettre à jour | Create and update |
| `adm.export.importStrategy.CREATE` | Créer seulement | Create only |
| `adm.export.importStrategy.UPDATE` | Mettre à jour seulement | Update only |
| `adm.export.field.retract` | Supprimer dans DHIS2 les valeurs retirées de la plateforme | Delete in DHIS2 the values withdrawn from the platform |
| `adm.export.field.retractHelpOff` | Désactivé : les valeurs déjà envoyées puis retirées de la plateforme restent dans DHIS2. | Off: values already sent and later withdrawn from the platform stay in DHIS2. |
| `adm.export.field.retractHelpOn` | Activé : un envoi complet d'une période supprime dans DHIS2 les valeurs que la plateforme ne produit plus. | On: a full export of a period deletes in DHIS2 the values the platform no longer produces. |
| `adm.export.field.format` | Format du fichier | File format |
| `adm.export.field.delimiter` | Séparateur | Delimiter |
| `adm.export.field.filePrefix` | Préfixe du nom de fichier | File name prefix |
| `adm.export.auth.intro` | Le secret est chiffré, puis n'est plus jamais affiché. | The secret is encrypted, then never shown again. |
| `adm.export.auth.mode` | Mode d'authentification | Authentication mode |
| `adm.export.auth.basic` | Compte de service, utilisateur et mot de passe | Service account, user name and password |
| `adm.export.auth.token` | Jeton d'accès personnel | Personal access token |
| `adm.export.auth.username` | Nom d'utilisateur | User name |
| `adm.export.auth.password` | Mot de passe | Password |
| `adm.export.auth.tokenField` | Jeton d'accès | Access token |
| `adm.export.auth.show` | Afficher pendant la saisie | Show while typing |
| `adm.export.auth.hide` | Masquer | Hide |
| `adm.export.auth.help` | Utilisez un compte dédié à la plateforme, avec les seuls droits d'import de valeurs agrégées. | Use an account dedicated to the platform, with aggregate value import rights only. |
| `adm.export.auth.reenter` | Nouvelle adresse : saisissez à nouveau le secret. Il n'est jamais transmis à une autre instance. | New address: enter the secret again. It is never sent to another instance. |
| `adm.export.review.secretEntered` | Secret saisi, il ne sera plus affiché | Secret entered, it will not be shown again |
| `adm.export.review.liveClosed` | Fermés | Closed |
| `adm.export.review.retractOff` | Désactivées (valeurs retirées conservées dans DHIS2) | Off (withdrawn values kept in DHIS2) |
| `adm.export.review.retractOn` | Activées (valeurs retirées supprimées dans DHIS2) | On (withdrawn values deleted in DHIS2) |
| `adm.export.review.deletions` | Suppressions | Deletions |
| `adm.export.review.liveSending` | Envois réels | Live sending |

## 4. Test de connexion

| Clé | FR | EN |
|---|---|---|
| `adm.export.test.run` | Tester la connexion | Test connection |
| `adm.export.test.retest` | Retester | Test again |
| `adm.export.test.running` | Test de connexion en cours… | Connection test in progress… |
| `adm.export.test.okVersion` | Connexion établie · DHIS2 {version} détectée | Connected · DHIS2 {version} detected |
| `adm.export.test.okNoVersion` | Connexion établie · version non communiquée par l'instance | Connected · version not reported by the instance |
| `adm.export.test.ok` | Connexion établie | Connected |
| `adm.export.test.testedAt` | Testé le {when} | Tested on {when} |
| `adm.export.test.last` | Dernier test | Last test |
| `adm.export.test.never` | Jamais testée | Never tested |
| `adm.export.test.fail.unauthorized` | Identifiants refusés par DHIS2. | Credentials refused by DHIS2. |
| `adm.export.test.fail.notFound` | Aucune instance DHIS2 à cette adresse. Vérifiez l'URL (sans « /api » à la fin). | No DHIS2 instance at this address. Check the URL (without "/api" at the end). |
| `adm.export.test.fail.redirect` | L'instance a répondu par une redirection, refusée par sécurité. Utilisez l'adresse finale en https. | The instance answered with a redirect, refused for security. Use the final https address. |
| `adm.export.test.fail.outbound` | Adresse refusée par la politique de sortie (adresse privée ou non sécurisée). Contactez l'exploitation. | Address refused by the outbound policy (private or insecure address). Contact operations. |
| `adm.export.test.fail.timeout` | Instance injoignable dans le délai de {seconds} s. | Instance unreachable within {seconds} s. |
| `adm.export.test.fail.network` | Instance injoignable (erreur réseau). | Instance unreachable (network error). |
| `adm.export.test.fail.http` | Réponse inattendue de l'instance (code {status}). | Unexpected answer from the instance (code {status}). |
| `adm.export.test.fail.generic` | Le test a échoué. Consultez le détail technique. | The test failed. See the technical detail. |
| `adm.export.test.fixAuth` | Remplacer le secret | Replace the secret |
| `adm.export.test.fixAddress` | Corriger l'adresse | Fix the address |
| `adm.export.technicalDetail` | Détail technique | Technical detail |
| `adm.export.technicalDetailNote` | Texte d'origine, non traduit. | Original text, not translated. |

## 5. Onglet Connexion, envois réels et confirmations

| Clé | FR | EN |
|---|---|---|
| `adm.export.conn.instance` | Instance | Instance |
| `adm.export.conn.auth` | Authentification | Authentication |
| `adm.export.conn.edit` | Modifier | Edit |
| `adm.export.conn.editLabel` | Modifier la section {section} | Edit section {section} |
| `adm.export.conn.secretSet` | Enregistré | Saved |
| `adm.export.conn.secretReplace` | Remplacer | Replace |
| `adm.export.conn.secretRemove` | Retirer | Remove |
| `adm.export.conn.targetActive` | Active | Enabled |
| `adm.export.conn.disable` | Désactiver | Disable |
| `adm.export.conn.enable` | Activer | Enable |
| `adm.export.conn.liveClosedLong` | Fermés : seule la simulation est possible | Closed: only simulation is possible |
| `adm.export.conn.liveOpenLong` | Ouverts : les envois partent vers l'instance | Open: exports are sent to the instance |
| `adm.export.conn.openLive` | Ouvrir les envois réels | Open live sending |
| `adm.export.conn.closeLive` | Fermer les envois réels | Close live sending |
| `adm.export.conn.openLiveNeedsTest` | Un test de connexion réussi est nécessaire. | A successful connection test is required. |
| `adm.export.schedule.frequency` | Fréquence | Frequency |
| `adm.export.schedule.daily` | Chaque jour | Every day |
| `adm.export.schedule.weekly` | Chaque semaine | Every week |
| `adm.export.schedule.monthly` | Chaque mois | Every month |
| `adm.export.schedule.time` | Heure (UTC) | Time (UTC) |
| `adm.export.schedule.timeHelp` | Soit {local} à Antananarivo. | That is {local} in Antananarivo. |
| `adm.export.schedule.weekday` | Jour de la semaine | Day of the week |
| `adm.export.schedule.dayOfMonth` | Jour du mois (1 à 28) | Day of the month (1 to 28) |
| `adm.export.schedule.periodType` | Période exportée | Exported period |
| `adm.export.schedule.lastComplete` | La dernière période complète est exportée à chaque exécution. | The last complete period is exported at each run. |
| `adm.export.trigger.onPublishNote` | Aucun appel automatique n'est encore branché par le circuit de validation. | No automatic call is wired by the validation workflow yet. |
| `adm.export.confirm.removeSecretTitle` | Retirer le secret ? | Remove the secret? |
| `adm.export.confirm.removeSecret` | Les tests et les envois vers {target} échoueront jusqu'à la saisie d'un nouveau secret. | Tests and exports to {target} will fail until a new secret is entered. |
| `adm.export.confirm.disableTitle` | Désactiver la cible ? | Disable the target? |
| `adm.export.confirm.disable` | Aucun envoi, planifié ou manuel, ne partira vers {target}. L'historique est conservé. | No export, scheduled or manual, will be sent to {target}. The history is kept. |
| `adm.export.confirm.openLiveTitle` | Ouvrir les envois réels ? | Open live sending? |
| `adm.export.confirm.openLive` | Les envois vers {target} ({host}) transmettront des valeurs à cette instance. Décision réservée à la Direction ; aucun envoi vers une instance nationale en phase pré-ateliers. | Exports to {target} ({host}) will transmit values to this instance. Decision reserved to management; no sending to a national instance before the workshops. |
| `adm.export.confirm.typeName` | Pour confirmer, saisissez le nom exact de la cible : {target} | To confirm, type the exact target name: {target} |
| `adm.export.confirm.typeNameMismatch` | Le nom saisi ne correspond pas. | The name entered does not match. |
| `adm.export.confirm.closeLiveTitle` | Fermer les envois réels ? | Close live sending? |
| `adm.export.confirm.closeLive` | Seule la simulation restera possible vers {target}. | Only simulation will remain possible to {target}. |
| `adm.export.toast.targetSaved` | Cible enregistrée et journalisée | Target saved and logged |
| `adm.export.toast.secretReplaced` | Secret remplacé et journalisé | Secret replaced and logged |
| `adm.export.toast.liveOpened` | Envois réels ouverts et journalisés | Live sending opened and logged |
| `adm.export.toast.liveClosed` | Envois réels fermés et journalisés | Live sending closed and logged |

## 6. Correspondances (parcours B)

| Clé | FR | EN |
|---|---|---|
| `adm.export.map.tabIndicators` | Indicateurs | Indicators |
| `adm.export.map.tabUnits` | Unités géographiques | Geographic units |
| `adm.export.map.indicatorProgress` | {mapped} sur {total} indicateurs mappés | {mapped} of {total} indicators mapped |
| `adm.export.map.unitProgress` | {mapped} sur {total} unités avec une unité d'organisation | {mapped} of {total} units with an organisation unit |
| `adm.export.map.blockingCount` | {count, plural, one {# problème empêche l'enregistrement} other {# problèmes empêchent l'enregistrement}} | {count, plural, one {# issue prevents saving} other {# issues prevent saving}} |
| `adm.export.map.conflictCount` | {count, plural, one {# conflit bloquant} other {# conflits bloquants}} | {count, plural, one {# blocking conflict} other {# blocking conflicts}} |
| `adm.export.map.goToRow` | Voir {code} | Go to {code} |
| `adm.export.map.search` | Rechercher un indicateur | Search for an indicator |
| `adm.export.map.searchUnit` | Rechercher une unité | Search for a unit |
| `adm.export.map.filter` | Afficher | Show |
| `adm.export.map.filterAll` | Tous | All |
| `adm.export.map.filterProblems` | Problèmes seulement | Issues only |
| `adm.export.map.filterUnmapped` | Non mappés seulement | Unmapped only |
| `adm.export.map.level` | Niveau | Level |
| `adm.export.map.col.indicator` | Indicateur | Indicator |
| `adm.export.map.col.element` | Élément DHIS2 | DHIS2 element |
| `adm.export.map.col.column` | Nom de colonne | Column name |
| `adm.export.map.col.combo` | Combinaison | Combination |
| `adm.export.map.col.transform` | Transformation | Transformation |
| `adm.export.map.col.state` | État | State |
| `adm.export.map.col.unit` | Unité (code) | Unit (code) |
| `adm.export.map.col.orgUnit` | Unité d'organisation | Organisation unit |
| `adm.export.map.col.origin` | Origine | Origin |
| `adm.export.map.caption` | Correspondances des indicateurs de la cible {target} | Indicator mappings of target {target} |
| `adm.export.map.captionUnits` | Correspondances des unités de la cible {target} | Unit mappings of target {target} |
| `adm.export.map.edit` | Modifier | Edit |
| `adm.export.map.editLabel` | Modifier la correspondance de {code} | Edit the mapping of {code} |
| `adm.export.map.map` | Mapper | Map |
| `adm.export.map.mapLabel` | Créer la correspondance de {code} | Create the mapping of {code} |
| `adm.export.map.state.complete` | Complet | Complete |
| `adm.export.map.state.unmapped` | Non mappé | Unmapped |
| `adm.export.map.state.inactive` | Inactif | Inactive |
| `adm.export.map.state.format` | Format invalide | Invalid format |
| `adm.export.map.state.conflict` | Conflit | Conflict |
| `adm.export.map.state.incomplete` | Incomplet | Incomplete |
| `adm.export.map.origin.target` | Correspondance de la cible | Target mapping |
| `adm.export.map.origin.reference` | Référentiel géographique | Geographic reference |
| `adm.export.map.origin.none` | Aucune | None |
| `adm.export.map.default` | (défaut) | (default) |
| `adm.export.map.dialogTitle` | Correspondance de {code} | Mapping of {code} |
| `adm.export.map.field.element` | Élément de données DHIS2 (UID) | DHIS2 data element (UID) |
| `adm.export.map.field.elementHelp` | Copiez l'UID depuis DHIS2. Aucune valeur n'est proposée automatiquement. | Copy the UID from DHIS2. No value is suggested automatically. |
| `adm.export.map.field.coc` | Combinaison d'options de catégorie (UID, facultatif) | Category option combination (UID, optional) |
| `adm.export.map.field.cocHelp` | Vide : combinaison par défaut de DHIS2. | Empty: DHIS2 default combination. |
| `adm.export.map.field.aoc` | Combinaison d'options d'attribut (UID, facultatif) | Attribute option combination (UID, optional) |
| `adm.export.map.field.scale` | Multiplicateur | Multiplier |
| `adm.export.map.field.decimals` | Décimales (vide : inchangé) | Decimals (empty: unchanged) |
| `adm.export.map.field.integer` | Arrondir à l'entier | Round to integer |
| `adm.export.map.field.example` | Exemple : {input} devient {output} | Example: {input} becomes {output} |
| `adm.export.map.field.active` | Active | Active |
| `adm.export.map.field.activeHelp` | Une correspondance inactive n'est pas envoyée et ne déclenche aucune suppression. | An inactive mapping is not sent and triggers no deletion. |
| `adm.export.map.field.orgUnit` | Unité d'organisation DHIS2 (UID) | DHIS2 organisation unit (UID) |
| `adm.export.map.err.uidFormat` | Format attendu : 11 caractères, une lettre puis des lettres ou des chiffres. | Expected format: 11 characters, a letter then letters or digits. |
| `adm.export.map.err.required` | Champ obligatoire. | Required field. |
| `adm.export.map.err.conflict` | Même élément et mêmes combinaisons que {code}. | Same element and combinations as {code}. |
| `adm.export.map.err.unitConflict` | Même unité d'organisation que {code}. | Same organisation unit as {code}. |
| `adm.export.map.warn.referenceConflict` | Ces unités partagent le même identifiant du référentiel : elles seront exclues de l'envoi. | These units share the same reference identifier: they will be excluded from the export. |
| `adm.export.map.serverConflict` | Le serveur a refusé : deux correspondances visent la même cible. | The server refused: two mappings point to the same target. |
| `adm.export.map.unsaved` | Les modifications ne sont pas enregistrées. | Changes are not saved. |
| `adm.export.map.saveDisabledProblems` | Corrigez les problèmes signalés avant d'enregistrer. | Fix the reported issues before saving. |
| `adm.export.map.saveDisabledNoChange` | Aucune modification à enregistrer. | No change to save. |
| `adm.export.map.confirmTitle` | Remplacer les correspondances de {target} ? | Replace the mappings of {target}? |
| `adm.export.map.confirmBody` | Ajouts : {added} · modifications : {changed} · retraits : {removed}. Retirer une correspondance ne supprime aucune valeur déjà présente dans DHIS2. L'ancienne et la nouvelle configuration sont journalisées. | Added: {added} · changed: {changed} · removed: {removed}. Removing a mapping deletes no value already in DHIS2. The previous and new configurations are logged. |
| `adm.export.map.leaveTitle` | Quitter sans enregistrer ? | Leave without saving? |
| `adm.export.map.leaveBody` | Les modifications des correspondances seront perdues. | The mapping changes will be lost. |
| `adm.export.map.leave` | Quitter | Leave |
| `adm.export.map.saved` | Correspondances enregistrées et journalisées | Mappings saved and logged |
| `adm.export.map.emptyIndicators` | Aucun indicateur actif. Les indicateurs se configurent dans Analyse. | No active indicator. Indicators are configured in Analytics. |
| `adm.export.map.emptyStart` | Commencez par saisir une ligne ou importer un CSV. | Start by entering a row or importing a CSV. |
| `adm.export.map.noMatch` | Aucun résultat pour « {query} ». | No result for "{query}". |
| `adm.export.map.clearSearch` | Effacer la recherche | Clear search |
| `adm.export.map.adminOnly` | Les correspondances sont gérées par un administrateur. | Mappings are managed by an administrator. |

## 7. Import et export CSV

| Clé | FR | EN |
|---|---|---|
| `adm.export.csv.import` | Importer un CSV | Import a CSV |
| `adm.export.csv.export` | Exporter en CSV | Export to CSV |
| `adm.export.csv.importTitle` | Importer des correspondances | Import mappings |
| `adm.export.csv.chooseFile` | Choisir un fichier CSV | Choose a CSV file |
| `adm.export.csv.formatHelp` | UTF-8, ligne d'en-tête obligatoire, séparateur virgule ou point-virgule. Colonnes : {columns} | UTF-8, header row required, comma or semicolon delimiter. Columns: {columns} |
| `adm.export.csv.replaceNote` | Le fichier remplace toutes les correspondances actuelles de cette liste. | The file replaces all current mappings of this list. |
| `adm.export.csv.read` | Fichier : {file} · {count, plural, one {# ligne lue} other {# lignes lues}} | File: {file} · {count, plural, one {# row read} other {# rows read}} |
| `adm.export.csv.added` | {count, plural, one {# ajout} other {# ajouts}} | {count, plural, one {# addition} other {# additions}} |
| `adm.export.csv.changed` | {count, plural, one {# modification} other {# modifications}} | {count, plural, one {# change} other {# changes}} |
| `adm.export.csv.unchanged` | {count, plural, one {# inchangée} other {# inchangées}} | {count, plural, one {# unchanged} other {# unchanged}} |
| `adm.export.csv.removed` | {count, plural, one {# retrait} other {# retraits}} | {count, plural, one {# removal} other {# removals}} |
| `adm.export.csv.errors` | {count, plural, one {# ligne en erreur : l'import est impossible tant qu'elle reste} other {# lignes en erreur : l'import est impossible tant qu'elles restent}} | {count, plural, one {# row in error: the import is impossible while it remains} other {# rows in error: the import is impossible while they remain}} |
| `adm.export.csv.errorsTitle` | Erreurs | Errors |
| `adm.export.csv.removedTitle` | Retraits (présents aujourd'hui, absents du fichier) | Removals (present today, missing from the file) |
| `adm.export.csv.lineError` | Ligne {line} · {code} : {reason} | Row {line} · {code}: {reason} |
| `adm.export.csv.err.header` | ligne d'en-tête absente ou incomplète | header row missing or incomplete |
| `adm.export.csv.err.unknownColumn` | colonne inconnue « {column} » | unknown column "{column}" |
| `adm.export.csv.err.unknownIndicator` | indicateur inconnu de la plateforme | indicator unknown to the platform |
| `adm.export.csv.err.unknownUnit` | unité inconnue du référentiel | unit unknown to the reference |
| `adm.export.csv.err.uidFormat` | UID mal formé | malformed UID |
| `adm.export.csv.err.duplicate` | doublon dans le fichier | duplicate in the file |
| `adm.export.csv.err.number` | valeur numérique invalide | invalid number |
| `adm.export.csv.err.tooMany` | Fichier trop long : {max} lignes au plus. | File too long: {max} rows at most. |
| `adm.export.csv.err.encoding` | Le fichier n'est pas en UTF-8. | The file is not UTF-8. |
| `adm.export.csv.apply` | Appliquer à la liste (non enregistré) | Apply to the list (not saved) |
| `adm.export.csv.applied` | Import appliqué à la liste. Vérifiez puis enregistrez. | Import applied to the list. Check, then save. |

## 8. Prévalidation et simulation (parcours C)

| Clé | FR | EN |
|---|---|---|
| `adm.export.pre.title` | Prévalidation · {target} · {period} | Pre-check · {target} · {period} |
| `adm.export.pre.step.scope` | Périmètre | Scope |
| `adm.export.pre.step.checks` | Contrôles | Checks |
| `adm.export.pre.step.simulate` | Simulation | Simulation |
| `adm.export.pre.step.result` | Résultat | Result |
| `adm.export.pre.step.send` | Envoi réel | Live sending |
| `adm.export.pre.period` | Période | Period |
| `adm.export.pre.periodValue` | {label} · {start} au {end} · période DHIS2 {code} | {label} · {start} to {end} · DHIS2 period {code} |
| `adm.export.pre.customRange` | Plage libre | Custom range |
| `adm.export.pre.customRangeWarn` | Plusieurs périodes DHIS2 seront produites. | Several DHIS2 periods will be produced. |
| `adm.export.pre.units` | Unités | Units |
| `adm.export.pre.unitsAll` | Toutes les unités | All units |
| `adm.export.pre.unitsSome` | {count, plural, one {# unité sélectionnée} other {# unités sélectionnées}} | {count, plural, one {# unit selected} other {# units selected}} |
| `adm.export.pre.unitsHelp` | Avec une sélection, les valeurs retirées ne sont pas calculées. | With a selection, withdrawn values are not computed. |
| `adm.export.pre.states` | États inclus | States included |
| `adm.export.pre.level.ok` | Conforme | Compliant |
| `adm.export.pre.level.warning` | Avertissement | Warning |
| `adm.export.pre.level.blocking` | Bloquant | Blocking |
| `adm.export.pre.level.unchecked` | Non vérifié | Not checked |
| `adm.export.pre.check.targetEnabled` | Cible active | Target enabled |
| `adm.export.pre.check.targetDisabled` | Cible désactivée | Target disabled |
| `adm.export.pre.check.lastTestOk` | Dernier test de connexion réussi ({when}) | Last connection test succeeded ({when}) |
| `adm.export.pre.check.lastTestFailed` | Dernier test de connexion en échec ({when}) | Last connection test failed ({when}) |
| `adm.export.pre.check.lastTestUnknown` | Résultat du dernier test de connexion non disponible | Last connection test result not available |
| `adm.export.pre.check.mappingsOk` | {count, plural, one {# correspondance active, sans conflit} other {# correspondances actives, sans conflit}} | {count, plural, one {# active mapping, no conflict} other {# active mappings, no conflict}} |
| `adm.export.pre.check.mappingsProblems` | {count, plural, one {# problème de correspondance} other {# problèmes de correspondance}} | {count, plural, one {# mapping issue} other {# mapping issues}} |
| `adm.export.pre.check.unitsMissing` | {count, plural, one {# unité sans unité d'organisation : ses valeurs seront exclues} other {# unités sans unité d'organisation : leurs valeurs seront exclues}} | {count, plural, one {# unit without organisation unit: its values will be excluded} other {# units without organisation unit: their values will be excluded}} |
| `adm.export.pre.check.indicatorsUnmapped` | {count, plural, one {# indicateur non mappé} other {# indicateurs non mappés}} | {count, plural, one {# indicator unmapped} other {# indicators unmapped}} |
| `adm.export.pre.check.metadataUnchecked` | Existence des UID dans DHIS2 : contrôle en ligne non disponible | UIDs existing in DHIS2: online check not available |
| `adm.export.pre.check.liveClosed` | Envois réels fermés sur cette cible : simulation seulement | Live sending closed on this target: simulation only |
| `adm.export.pre.check.see` | Voir | See |
| `adm.export.pre.simulateAllowed` | La simulation est possible malgré les bloquants : elle n'envoie rien. | Simulation is possible despite blocking items: it sends nothing. |
| `adm.export.pre.simulate` | Lancer la simulation | Run the simulation |
| `adm.export.pre.simulateAgain` | Relancer la simulation | Run the simulation again |
| `adm.export.pre.queued` | Simulation en file d'attente… | Simulation queued… |
| `adm.export.pre.running` | Calcul des valeurs… | Computing values… |
| `adm.export.pre.duplicate` | Une simulation identique est déjà en cours. | An identical simulation is already running. |
| `adm.export.pre.openDuplicate` | Voir la simulation en cours | See the running simulation |
| `adm.export.res.title` | Résultat de la simulation · {period} · {when} | Simulation result · {period} · {when} |
| `adm.export.res.done` | Simulation terminée. Rien n'a été envoyé. | Simulation finished. Nothing was sent. |
| `adm.export.res.ready` | {count, plural, one {# valeur prête} other {# valeurs prêtes}} | {count, plural, one {# value ready} other {# values ready}} |
| `adm.export.res.excluded` | {count, plural, one {# valeur exclue} other {# valeurs exclues}} | {count, plural, one {# value excluded} other {# values excluded}} |
| `adm.export.res.toRetract` | {count, plural, one {# valeur à retirer de DHIS2} other {# valeurs à retirer de DHIS2}} | {count, plural, one {# value to withdraw from DHIS2} other {# values to withdraw from DHIS2}} |
| `adm.export.res.retractWarn` | {count, plural, one {# valeur déjà présente dans DHIS2 serait supprimée lors d'un envoi complet.} other {# valeurs déjà présentes dans DHIS2 seraient supprimées lors d'un envoi complet.}} | {count, plural, one {# value already in DHIS2 would be deleted by a full export.} other {# values already in DHIS2 would be deleted by a full export.}} |
| `adm.export.res.noValue` | Aucun lot validé ou publié sur cette période. | No validated or published batch for this period. |
| `adm.export.res.byReason` | Exclusions par motif | Exclusions by reason |
| `adm.export.res.fix` | Corriger | Fix |
| `adm.export.res.fixLabel` | Corriger : {reason} | Fix: {reason} |
| `adm.export.res.askAdmin` | Signalez-le à un administrateur. | Report it to an administrator. |
| `adm.export.res.normal` | normal, aucune action | normal, no action |
| `adm.export.res.preview` | Aperçu ({shown} premières valeurs sur {total}) | Preview (first {shown} values of {total}) |
| `adm.export.res.showMore` | Voir plus | Show more |
| `adm.export.res.col.element` | Élément | Element |
| `adm.export.res.col.orgUnit` | Unité d'org. | Org. unit |
| `adm.export.res.col.period` | Période | Period |
| `adm.export.res.col.combo` | Combinaison | Combination |
| `adm.export.res.col.value` | Valeur | Value |
| `adm.export.res.previewCaption` | Aperçu de la charge de la simulation, période {period} | Preview of the simulation payload, period {period} |
| `adm.export.res.hash` | Empreinte de la charge (SHA-256) | Payload fingerprint (SHA-256) |
| `adm.export.res.copyHash` | Copier l'empreinte | Copy the fingerprint |
| `adm.export.res.downloadCsv` | Télécharger en CSV | Download as CSV |
| `adm.export.res.downloadCsvLabel` | Télécharger en CSV la charge de la simulation de la période {period} | Download as CSV the simulation payload for period {period} |
| `adm.export.res.notReady` | Disponible à la fin de la simulation | Available when the simulation ends |
| `adm.export.res.liveUnavailable` | Envoi réel : indisponible, les envois réels sont fermés sur cette cible. | Live sending: unavailable, live sending is closed on this target. |
| `adm.export.res.liveBlocked` | Envoi réel : indisponible tant qu'un contrôle est bloquant. | Live sending: unavailable while a check is blocking. |
| `adm.export.res.dhisSimulate` | Simuler dans DHIS2 (labo) | Simulate in DHIS2 (lab) |
| `adm.export.res.providerUnavailable` | Le calcul des valeurs n'est pas disponible sur cette instance. Contactez l'exploitation. | Value computation is not available on this instance. Contact operations. |
| `adm.export.reason.state_not_exportable` | État non exportable | State not exportable |
| `adm.export.reason.no_mapping` | Sans correspondance d'indicateur | No indicator mapping |
| `adm.export.reason.unit_not_mapped` | Unité sans unité d'organisation | Unit without organisation unit |
| `adm.export.reason.no_value` | Valeur absente | Missing value |
| `adm.export.reason.period_mismatch` | Hors de la période | Outside the period |
| `adm.export.reason.suppressed` | Petites cellules masquées (protection) | Small cells hidden (protection) |
| `adm.export.reason.target_conflict` | Deux valeurs pour la même cible | Two values for the same target |
| `adm.export.send.button` | Envoyer vers DHIS2 | Send to DHIS2 |
| `adm.export.send.needSimulation` | Lancez d'abord une simulation de cette période. | Run a simulation of this period first. |
| `adm.export.send.confirmTitle` | Envoyer vers {target} ? | Send to {target}? |
| `adm.export.send.confirmBody` | Instance : {host} · période : {period} ({code}) · {rows} valeurs prêtes selon la simulation de {when}. | Instance: {host} · period: {period} ({code}) · {rows} values ready according to the simulation of {when}. |
| `adm.export.send.confirmRetract` | {count, plural, one {# valeur serait supprimée de DHIS2.} other {# valeurs seraient supprimées de DHIS2.}} | {count, plural, one {# value would be deleted from DHIS2.} other {# values would be deleted from DHIS2.}} |
| `adm.export.send.confirmRecompute` | Les valeurs sont recalculées au moment de l'envoi : si des lots ont changé depuis la simulation, le nombre peut différer. L'envoi est journalisé. | Values are computed again when sending: if batches changed since the simulation, the number may differ. The export is logged. |
| `adm.export.send.confirm` | Envoyer | Send |

## 9. Échanges (parcours D)

| Clé | FR | EN |
|---|---|---|
| `adm.export.jobs.title` | Échanges · {target} | Exchanges · {target} |
| `adm.export.jobs.toHandle` | À traiter | To handle |
| `adm.export.jobs.failedCount` | {count, plural, one {# échec} other {# échecs}} | {count, plural, one {# failure} other {# failures}} |
| `adm.export.jobs.partialCount` | {count, plural, one {# partiel} other {# partiels}} | {count, plural, one {# partial} other {# partial}} |
| `adm.export.jobs.retryWaitCount` | {count, plural, one {# nouvelle tentative prévue} other {# nouvelles tentatives prévues}} | {count, plural, one {# retry scheduled} other {# retries scheduled}} |
| `adm.export.jobs.filter.result` | Résultat | Result |
| `adm.export.jobs.filter.mode` | Mode | Mode |
| `adm.export.jobs.filter.all` | Tous | All |
| `adm.export.jobs.filter.from` | Lancé à partir du | Started from |
| `adm.export.jobs.filter.to` | Lancé jusqu'au | Started until |
| `adm.export.jobs.filter.clear` | Effacer les filtres | Clear filters |
| `adm.export.jobs.filter.pageNote` | Filtre appliqué aux échanges chargés. | Filter applied to the loaded exchanges. |
| `adm.export.jobs.shown` | {count, plural, one {# échange affiché} other {# échanges affichés}} | {count, plural, one {# exchange shown} other {# exchanges shown}} |
| `adm.export.jobs.loadMore` | Charger les suivants | Load more |
| `adm.export.jobs.col.started` | Lancé le | Started |
| `adm.export.jobs.col.values` | Valeurs | Values |
| `adm.export.jobs.caption` | Échanges de la cible {target} | Exchanges of target {target} |
| `adm.export.jobs.detail` | Voir le détail | View details |
| `adm.export.jobs.detailLabel` | Voir le détail de l'échange de la période {period} lancé le {when} | View details of the exchange for period {period} started on {when} |
| `adm.export.jobs.nextAttempt` | Nouvelle tentative {when} ({attempt} sur {max}) | Next attempt {when} ({attempt} of {max}) |
| `adm.export.jobs.scheduled` | planifié | scheduled |
| `adm.export.jobs.empty` | Aucun échange pour cette cible. Lancez une simulation depuis l'onglet Prévalidation. | No exchange for this target. Run a simulation from the Pre-check tab. |
| `adm.export.jobs.emptyFiltered` | Aucun échange ne correspond aux filtres. | No exchange matches the filters. |
| `adm.export.job.title` | Échange du {when} · {mode} · {trigger} | Exchange of {when} · {mode} · {trigger} |
| `adm.export.job.timeline` | Chronologie | Timeline |
| `adm.export.job.created` | Créé {when} | Created {when} |
| `adm.export.job.started` | Démarré {when} | Started {when} |
| `adm.export.job.finished` | Terminé {when} | Finished {when} |
| `adm.export.job.attempt` | Tentative {attempt} sur {max} | Attempt {attempt} of {max} |
| `adm.export.job.scope` | Périmètre | Scope |
| `adm.export.job.scopeValue` | Période {period} ({code}) · {units} · États : {states} | Period {period} ({code}) · {units} · States: {states} |
| `adm.export.job.forced` | Renvoi complet demandé | Full re-send requested |
| `adm.export.job.response` | Réponse de DHIS2 | DHIS2 response |
| `adm.export.job.httpStatus` | Code HTTP {status} · Statut {dhisStatus} | HTTP code {status} · Status {dhisStatus} |
| `adm.export.job.counts` | Attendu {expected} · Importées {imported} · Mises à jour {updated} · Ignorées {ignored} · Supprimées {deleted} | Expected {expected} · Imported {imported} · Updated {updated} · Ignored {ignored} · Deleted {deleted} |
| `adm.export.job.countsMismatch` | Les comptes de DHIS2 ne couvrent pas toutes les valeurs envoyées : l'échange n'est pas considéré comme réussi. | DHIS2 counts do not cover every value sent: the exchange is not considered successful. |
| `adm.export.job.conflicts` | {count, plural, one {# conflit} other {# conflits}} | {count, plural, one {# conflict} other {# conflicts}} |
| `adm.export.job.dhisMessage` | message d'origine DHIS2 (non traduit) | original DHIS2 message (not translated) |
| `adm.export.job.excludedBefore` | {count, plural, one {# exclusion avant envoi} other {# exclusions avant envoi}} | {count, plural, one {# exclusion before sending} other {# exclusions before sending}} |
| `adm.export.job.retracted` | {count, plural, one {# valeur retirée de DHIS2} other {# valeurs retirées de DHIS2}} | {count, plural, one {# value withdrawn from DHIS2} other {# values withdrawn from DHIS2}} |
| `adm.export.job.skipped` | {count, plural, one {# valeur inchangée non renvoyée} other {# valeurs inchangées non renvoyées}} | {count, plural, one {# unchanged value not re-sent} other {# unchanged values not re-sent}} |
| `adm.export.job.byScheduler` | Lancé par la planification | Started by the scheduler |
| `adm.export.job.byPerson` | Lancé manuellement | Started manually |
| `adm.export.job.retryOf` | Relance de l'échange du {when} | Re-run of the exchange of {when} |
| `adm.export.job.retriedAs` | Relancé le {when} | Re-run on {when} |
| `adm.export.job.openRetry` | Voir l'échange | See the exchange |
| `adm.export.job.notFound` | Échange introuvable ou non autorisé. | Exchange not found or not allowed. |
| `adm.export.job.back` | Retour aux échanges | Back to exchanges |
| `adm.export.job.downloadJson` | Télécharger la charge (JSON) | Download the payload (JSON) |
| `adm.export.explain.queued` | En file d'attente : le traitement démarre dans quelques secondes. | Queued: processing starts in a few seconds. |
| `adm.export.explain.running` | Envoi en cours. | Sending in progress. |
| `adm.export.explain.succeeded` | DHIS2 a confirmé toutes les valeurs envoyées. | DHIS2 confirmed every value sent. |
| `adm.export.explain.dry_run` | Simulation : rien n'a été envoyé. | Simulation: nothing was sent. |
| `adm.export.explain.partial` | DHIS2 n'a pas confirmé toutes les valeurs (conflits ou comptes incomplets). Rien n'est noté comme envoyé : tout repartira au prochain envoi. | DHIS2 did not confirm every value (conflicts or incomplete counts). Nothing is recorded as sent: everything will be sent again next time. |
| `adm.export.explain.failed` | L'envoi a échoué ; rien n'a été enregistré dans DHIS2. Les valeurs repartiront au prochain envoi. | The export failed; nothing was recorded in DHIS2. The values will be sent again next time. |
| `adm.export.explain.retry_wait` | Erreur temporaire ; nouvelle tentative automatique {when} (tentative {attempt} sur {max}). | Temporary error; automatic retry {when} (attempt {attempt} of {max}). |
| `adm.export.explain.refused` | Envoi refusé avant tout appel à DHIS2. Vérifiez la cible (active, envois réels ouverts, états exportables). | Export refused before any call to DHIS2. Check the target (enabled, live sending open, exportable states). |
| `adm.export.retry.button` | Relancer cet envoi… | Re-run this export… |
| `adm.export.retry.buttonLabel` | Relancer l'envoi de la période {period} | Re-run the export for period {period} |
| `adm.export.retry.confirmTitle` | Relancer l'envoi de la période {period} vers {target} ? | Re-run the export for period {period} to {target}? |
| `adm.export.retry.confirmBody` | Mode : {mode}. Toutes les valeurs de la période seront renvoyées ; DHIS2 met à jour les valeurs existantes sans créer de doublon. | Mode: {mode}. Every value of the period will be sent again; DHIS2 updates existing values without creating duplicates. |
| `adm.export.retry.confirmRetract` | Les valeurs retirées de la plateforme depuis le dernier envoi seront supprimées de DHIS2. | Values withdrawn from the platform since the last export will be deleted from DHIS2. |
| `adm.export.retry.adviceSimulate` | Conseil : relancez d'abord une simulation de la même période. | Tip: first run a simulation of the same period. |
| `adm.export.retry.simulateFirst` | Simuler d'abord | Simulate first |
| `adm.export.retry.confirm` | Relancer | Re-run |
| `adm.export.retry.liveClosed` | Les envois réels sont fermés sur cette cible. | Live sending is closed on this target. |
| `adm.export.retry.notRetryable` | Cet échange ne peut plus être relancé (statut : {status}). | This exchange can no longer be re-run (status: {status}). |
| `adm.export.retry.done` | Nouvel envoi créé et journalisé | New export created and logged |

## 10. Erreurs serveur (codes existants, `docs/api/integrations.md`)

| Clé | FR | EN |
|---|---|---|
| `adm.export.err.state_not_exportable` | Ces états ne sont pas exportables pour cette cible : {states}. | These states are not exportable for this target: {states}. |
| `adm.export.err.live_disabled` | Les envois réels sont fermés sur cette cible ; la simulation reste possible. | Live sending is closed on this target; simulation is still possible. |
| `adm.export.err.target_disabled` | La cible est désactivée. | The target is disabled. |
| `adm.export.err.not_retryable` | Cet échange ne peut pas être relancé. | This exchange cannot be re-run. |
| `adm.export.err.not_ready` | La charge n'est pas encore prête. | The payload is not ready yet. |
| `adm.export.err.invalid_config` | Configuration refusée : vérifiez les champs signalés. | Configuration refused: check the highlighted fields. |
| `adm.export.err.duplicate_mapping` | Deux correspondances visent la même cible. | Two mappings point to the same target. |
| `adm.export.err.schedule_required` | Un planning est nécessaire pour le déclencheur « Planifié ». | A schedule is required for the "Scheduled" trigger. |
| `adm.export.err.credentials_required` | Nouvelle adresse : saisissez à nouveau le secret. | New address: enter the secret again. |
| `adm.export.err.outbound_refused` | Adresse refusée par la politique de sortie. | Address refused by the outbound policy. |
| `adm.export.err.provider_unavailable` | Le calcul des valeurs n'est pas disponible sur cette instance. | Value computation is not available on this instance. |
| `adm.export.err.nameTaken` | Ce nom est déjà utilisé. | This name is already used. |
| `adm.export.err.forbidden` | Droits insuffisants pour cette action. | Insufficient rights for this action. |

## 11. Accessibilité (noms et annonces)

| Clé | FR | EN |
|---|---|---|
| `adm.export.a11y.stepCurrent` | Étape en cours : {step} | Current step: {step} |
| `adm.export.a11y.stepDone` | Étape terminée : {step} | Completed step: {step} |
| `adm.export.a11y.jobStatusChanged` | Échange de la période {period} : {status} | Exchange for period {period}: {status} |
| `adm.export.a11y.testResult` | Résultat du test de connexion : {result} | Connection test result: {result} |
| `adm.export.a11y.rowState` | {code} : {state} | {code}: {state} |
| `adm.export.a11y.disabledReason` | Indisponible : {reason} | Unavailable: {reason} |

## 12. Clé existante à modifier

| Clé | FR | EN | Motif |
|---|---|---|---|
| `adm.export.secretSaved` | Enregistrés · se terminent par {hint} | Saved · ends with {hint} | La variable `last4` devient `hint` pour suivre le champ serveur `secretHint` (défaut D1). Sans `secretHint` (secret de moins de 12 caractères) : `adm.export.conn.secretSet`. Changer la variable dans les deux langues en même temps (test `i18n.test.ts`). |
