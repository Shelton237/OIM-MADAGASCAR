# Préflight avant export DHIS2 — catalogue des contrôles (MDH-02, entrée de MDH-06)

**Auteur :** agent `dhis2-specialist` · **Date :** 14 novembre 2026 · **Statut : spécification proposée**, rien n'est implémenté par ce document. Implémentation : `workflow-reports` (MDH-06) ; schémas : `data-core` ; tests : `integration-qa`.

## Principes

1. **Deux niveaux.** *Hors ligne* : aucun appel réseau, réalisable dès maintenant avec des UID fictifs. *En ligne* : appels **en lecture** (`GET`) à l'API de métadonnées de l'instance cible ; jamais d'écriture, jamais de `force`.
2. **Les droits ne se déduisent jamais de `/api/system/info`.** Une réponse 200 prouve seulement que l'URL répond et que l'authentification passe. Les droits d'écriture se lisent sur le partage du jeu de données (`access.data.write`) et sur le périmètre de saisie du compte (`/api/me`) ; la preuve finale reste un import `dryRun=true` (P-ON-12), soumis à autorisation.
3. **Sévérité.** *Bloquant* : l'envoi réel est refusé et l'essai à blanc signale l'erreur. *Avertissement* : l'envoi reste possible après lecture, l'avertissement est conservé dans le résumé de la tâche et l'audit.
4. **Rien n'est deviné.** Un contrôle en échec ne propose jamais une valeur de remplacement (UID « proche », unité de même nom, période voisine).
5. **Préflight en ligne non exécuté = avertissement visible** : « Métadonnées DHIS2 non vérifiées en ligne » sur toute tâche dont le préflight en ligne n'a pas été réalisé depuis la dernière modification de la cible ou des correspondances.
6. **Ordre des appels en ligne** : version et calendrier → compte → jeu de données → éléments → combos → unités → périodes. Lecture par lots (`filter=id:in:[…]`, au plus quelques centaines d'UID par appel), délai et règles de sortie identiques au connecteur. Les réponses ne sont pas conservées en entier : seul le résultat du contrôle l'est.

État actuel : **existe** (contrôle équivalent présent), **partiel** (présent mais incomplet ou non bloquant), **absent**.

## A. Contrôles hors ligne

| ID | Contrôle | Sévérité | Message utilisateur (FR) | État dans MDP |
|---|---|---|---|---|
| P-OFF-01 | URL en `https`, sans identifiants, hôte non privé (sauf liste blanche) | Bloquant | « L'adresse DHIS2 doit être en https et publique (ou autorisée par l'exploitation). » | Existe — `service.ts:103-111`, `urls.ts` (ADR-0022) |
| P-OFF-02 | Secret présent ; `username` présent si `authType = basic` | Bloquant | « Identifiants incomplets : renseigner l'utilisateur et le mot de passe, ou un jeton. » | Partiel — secret optionnel, `username` non exigé (`dhis2.ts:16-17`, AUD-13) |
| P-OFF-03 | Format UID `^[A-Za-z][A-Za-z0-9]{10}$` pour dataElement, COC, AOC, orgUnit, dataSet | Bloquant | « Identifiant DHIS2 invalide : {valeur} (11 caractères, commençant par une lettre). » | Absent — `exportMappingSchema`, `unitMappingSchema` (`packages/shared/src/integrations.ts`), `dhis2.ts:21` (AUD-05) |
| P-OFF-04 | `targetOptions` limité à `categoryOptionCombo` et `attributeOptionCombo` | Bloquant | « Option de correspondance inconnue : {clé}. » | Absent (AUD-06) |
| P-OFF-05 | Unicité : un indicateur une fois ; (élément, COC, AOC) une fois ; unité MDP une fois ; UID d'unité une fois | Bloquant | « Deux correspondances visent la même donnée DHIS2 : {élément}/{combo}. » | Existe — `service.ts:276-281`, `:325-328` ; construction `points.ts:232-243` (`target_conflict`) |
| P-OFF-06 | La période demandée est exactement une période du `periodType` de la cible | Bloquant | « La période {libellé} ne correspond pas au type de période {type} attendu par DHIS2. » | Absent — `periods.ts:23-42` (AUD-02) |
| P-OFF-07 | `schedule.periodType` = `config.periodType` | Bloquant | « La planification et la cible n'ont pas le même type de période. » | Absent — `service.ts:776` vs `:632` |
| P-OFF-08 | États exportables (cible ∩ workflow ∩ fournisseur) | Bloquant | « Les états demandés ne peuvent pas quitter la plateforme : {états}. » | Existe — `service.ts:376-382`, `:413-418`, `:604-607` |
| P-OFF-09 | Transmission réelle activée (`liveEnabled`) pour un envoi réel | Bloquant | « Transmission réelle non activée pour cette cible : lancer un essai à blanc. » | Existe — `service.ts:410-412`, `:602` |
| P-OFF-10 | Indicateurs actifs sans correspondance (`no_mapping`) | Avertissement | « {n} indicateurs ne sont pas mis en correspondance et ne seront pas transmis. » | Partiel — compté dans `summary.excluded`, non présenté comme contrôle |
| P-OFF-11 | Unités avec données mais sans UID (`unit_not_mapped`) | Avertissement (bloquant si 100 %) | « {n} unités sans identifiant DHIS2 : leurs valeurs ne seront pas transmises. » | Partiel — exclusion comptée (`points.ts:213-217`) |
| P-OFF-12 | Petits effectifs exclus (`suppressed`) | Information | « {n} valeurs masquées (petits effectifs) ne seront pas transmises. » | Existe — `points.ts:187-194` |
| P-OFF-13 | `retractRemoved` explicitement choisi ; `true` seulement avec référence de décision EXT-08 | Bloquant | « Suppression automatique dans DHIS2 non autorisée tant que la politique de suppression n'est pas décidée (EXT-08). » | Absent — défaut `true` (`dhis2.ts:27`, AUD-01) |
| P-OFF-14 | Essai à blanc annonçant `toRetract > 0` | Bloquant pour l'envoi réel sans confirmation | « {n} valeurs déjà transmises seraient supprimées de DHIS2. Confirmer explicitement. » | Partiel — annoncé (`service.ts:660`), aucune confirmation |
| P-OFF-15 | `importStrategy = CREATE_AND_UPDATE` | Bloquant | « Seule la stratégie création et mise à jour est autorisée. » | Partiel — défaut correct, `CREATE`/`UPDATE` acceptés (`dhis2.ts:18`, AUD-10) |
| P-OFF-16 | Registre lié à l'instance : origine actuelle = origine du registre | Bloquant (ou réinitialisation auditée) | « L'adresse DHIS2 a changé : l'historique de transmission doit être réinitialisé avant l'envoi. » | Absent (AUD-03) |
| P-OFF-17 | Cible DHIS2 rattachée à un seul projet, ou absence de collision inter-projets | Bloquant | « Deux projets écriraient la même donnée DHIS2. » | Absent (AUD-04) |
| P-OFF-18 | Transformation cohérente : `integer` pour les comptes, valeur finie, format décimal sans exposant | Avertissement | « La valeur {v} de {indicateur} n'est pas un entier alors que l'indicateur est un compte. » | Partiel — `points.ts:154-162`, `:209-212` |
| P-OFF-19 | Taille de la charge (nombre de valeurs) sous le seuil de découpage | Avertissement | « Envoi volumineux ({n} valeurs) : il sera découpé. » | Absent (AUD-10) |
| P-OFF-20 | UID fictifs (préfixe `FICT`, voir `gabarit-mapping.md`) interdits sur une cible non marquée laboratoire | Bloquant | « Des identifiants fictifs ne peuvent pas être envoyés à une instance réelle. » | Absent |

## B. Contrôles en ligne (lecture seule)

Les champs et chemins ci-dessous sont ceux de l'API de métadonnées DHIS2 ; leur forme exacte par version (2.39, 2.40, 2.41) **est à confirmer sur le laboratoire (MDH-03)** avant d'être figée dans le code.

| ID | Contrôle | Appel (lecture) | Sévérité | Message utilisateur (FR) | État dans MDP |
|---|---|---|---|---|---|
| P-ON-01 | Version et calendrier de l'instance ; version dans la plage supportée ; calendrier ISO | `GET /api/system/info` (champs `version`, `calendar`) | Bloquant si hors plage ; avertissement si inconnue | « Version DHIS2 {v} non prise en charge » / « Calendrier {c} non pris en charge. » | Partiel — test de connexion lit `version`, ne la conserve pas, ne lit pas le calendrier (`dhis2.ts:133-151`) |
| P-ON-02 | Identité du compte, autorités, unités de saisie | `GET /api/me?fields=id,username,authorities,organisationUnits[id,path]` | Avertissement (ne prouve pas l'écriture) | « Compte {utilisateur} : périmètre de saisie {n} unités. » | Absent |
| P-ON-03 | Chaque `dataElement` existe, `domainType = AGGREGATE`, `valueType` numérique compatible avec la transformation (entier, entier positif/≥ 0, nombre, pourcentage) ; `zeroIsSignificant` relevé | `GET /api/dataElements?filter=id:in:[…]&fields=id,name,domainType,valueType,aggregationType,zeroIsSignificant,categoryCombo[id]` | Bloquant (absent, non agrégé, non numérique) ; avertissement (zéro non significatif, entier attendu mais `integer` non coché) | « L'élément {uid} est introuvable » / « n'est pas un élément agrégé numérique » / « les zéros ne seront pas enregistrés par DHIS2. » | Absent |
| P-ON-04 | Chaque `categoryOptionCombo` appartient au catCombo de son élément ; COC absent seulement si le catCombo est le combo par défaut | `GET /api/categoryCombos?filter=id:in:[…]&fields=id,isDefault,categoryOptionCombos[id]` | Bloquant | « La ventilation {coc} n'appartient pas à l'élément {de}. » / « L'élément {de} exige une ventilation. » | Absent |
| P-ON-05 | `attributeOptionCombo` appartient au catCombo d'attribut du jeu de données ; absent seulement si ce combo est le combo par défaut ; options d'attribut valides aux dates de la période et pour l'unité | `GET /api/dataSets/{uid}?fields=categoryCombo[id,isDefault,categoryOptionCombos[id]]` ; `GET /api/categoryOptionCombos?filter=id:in:[…]&fields=id,categoryOptions[id,startDate,endDate,organisationUnits[id]]` | Bloquant (appartenance) ; avertissement (dates, unités) | « Le combo d'attribut {aoc} n'est pas valide pour le jeu de données {ds}. » | Absent |
| P-ON-06 | Le jeu de données existe, son `periodType` égale celui de la cible, chaque élément mis en correspondance en fait partie | `GET /api/dataSets/{uid}?fields=id,name,periodType,dataSetElements[dataElement[id],categoryCombo[id]]` | Bloquant | « Le jeu de données {ds} est de type {t} alors que la cible est configurée en {t'}. » / « L'élément {de} ne fait pas partie du jeu de données. » | Absent |
| P-ON-07 | Chaque `orgUnit` existe, est ouverte à la date de la période | `GET /api/organisationUnits?filter=id:in:[…]&fields=id,name,level,path,openingDate,closedDate` | Bloquant (absente, fermée) | « L'unité {uid} est introuvable » / « fermée le {date}. » | Absent |
| P-ON-08 | Chaque `orgUnit` est **affectée au jeu de données** | `GET /api/dataSets/{uid}?fields=organisationUnits[id]` (ou `GET /api/organisationUnits?filter=dataSets.id:eq:{uid}&fields=id`) | Bloquant | « L'unité {uid} n'est pas affectée au jeu de données {ds}. » | Absent |
| P-ON-09 | Chaque `orgUnit` est dans le périmètre de saisie du compte (son `path` contient une unité de `/api/me` → `organisationUnits`) | Résultats P-ON-02 + P-ON-07 | Bloquant | « Le compte d'import ne peut pas saisir de données pour l'unité {uid}. » | Absent |
| P-ON-10 | Période ouverte : non future au-delà de `openFuturePeriods` ; si `dataInputPeriods` défini, aujourd'hui dans `[openingDate, closingDate]` de la période ; si `expiryDays > 0`, fin de période + `expiryDays` ≥ aujourd'hui (sinon chercher une exception de verrouillage) | `GET /api/dataSets/{uid}?fields=expiryDays,openFuturePeriods,dataInputPeriods[period[id],openingDate,closingDate]` ; `GET /api/lockExceptions?filter=dataSet.id:eq:{uid}` | Bloquant (verrouillée sans exception) ; avertissement (exception présente, expiration imminente) | « La période {p} est verrouillée dans DHIS2 (délai de saisie dépassé). Demander une exception au ministère. » | Absent |
| P-ON-11 | Droits d'écriture du compte via le partage : `access.data.write = true` sur le jeu de données (et lecture des métadonnées sur les éléments, combos et options d'attribut) | `GET /api/dataSets/{uid}?fields=access` (accès calculé pour l'utilisateur courant) ; en 2.41 lire `sharing`/`access`, jamais les propriétés historiques | Bloquant | « Le compte d'import n'a pas le droit d'écrire des données dans le jeu de données {ds} (partage). » | Absent |
| P-ON-12 | Simulation d'import par DHIS2 : `POST /api/dataValueSets?dryRun=true` de la charge exacte ; aucune écriture, seul contrôle qui confirme tous les points précédents ensemble | **POST**, hors du cadre « lecture seule » : sur laboratoire uniquement tant que la DG n'a pas autorisé un contact avec une instance nationale | Bloquant si conflits | « Simulation DHIS2 : {n} conflits (voir détail). » | Absent — `dryRun` toujours `false` (`service.ts:672`, AUD-07) |
| P-ON-13 | Données déjà approuvées pour la période/unité (verrou d'approbation) | Lecture des approbations du jeu de données — chemin et champs **à confirmer en laboratoire** | Avertissement | « Des données de cette période sont approuvées dans DHIS2 : l'import peut être refusé. » | Absent |
| P-ON-14 | Rétractation : droits de suppression du compte | **À confirmer en laboratoire** (autorité et partage requis pour `importStrategy=DELETE`) | Bloquant si `retractRemoved = true` | « Le compte ne peut pas supprimer de valeurs dans DHIS2. » | Absent |

## C. Ce qui ne doit pas être conclu

- Une réussite de `GET /api/system/info` ou de `GET /api/me` **ne vaut pas** droit d'import.
- La présence d'une autorité dans `/api/me` ne suffit pas : le partage « données : écriture » du jeu de données et l'affectation des unités sont nécessaires.
- Un préflight réussi sur le laboratoire ne vaut pas pour l'instance nationale (métadonnées, partage et verrous diffèrent).
- Un succès sur `FakeDhis2` ne vaut ni préflight en ligne ni interopérabilité (DoD, `TEAM.md`).

## D. Présentation attendue (pour `ux-product-designer` / `frontend`)

Résultat par contrôle : identifiant, sévérité (texte + icône, jamais la couleur seule), message FR/EN, objet concerné, date du contrôle, niveau (hors ligne / en ligne). Un bouton « Lancer le préflight en ligne » distinct de « Essai à blanc » ; un envoi réel exige 0 bloquant et l'acquittement des avertissements, consigné dans l'audit.

## Sources

- API DHIS2 2.40, Data (import, `dryRun`, verrous évoqués par `force`) : <https://docs.dhis2.org/cs/develop/using-the-api/dhis-core-version-240/data.html>
- API DHIS2 2.40, partage : <https://docs.dhis2.org/pt/develop/using-the-api/dhis-core-version-240/sharing.html> ; guide « About sharing of objects » : <https://docs.dhis2.org/en/use/user-guides/dhis-core-version-242/configuring-the-system/about-sharing-of-objects.html> ; interprétation de la chaîne d'accès (métadonnées / données) : <https://community.dhis2.org/t/interpretation-of-the-access-string/57734>
- Notes de version 2.41 (propriétés de partage historiques retirées) : <https://dhis2.github.io/dhis2-releases/releases/2.41>
- API de métadonnées (référence des champs à confirmer en laboratoire) : <https://docs.dhis2.org/en/develop/using-the-api/dhis-core-version-242/metadata.html>
