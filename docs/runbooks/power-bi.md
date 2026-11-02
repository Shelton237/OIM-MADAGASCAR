# Connecter Power BI au flux de données validées

**Qui** : administrateur de la plateforme ou chef de projet (jeton) ; la personne qui construit le rapport Power BI chez le partenaire (connexion, modèle, rafraîchissement). **Quand** : pour chaque organisation (ministère, OMS, cluster) qui doit disposer des agrégats validés dans ses propres tableaux de bord. Décision : ADR-0029 (la plateforme est la source de vérité ; Power BI est une couche de partage). Contrat : `docs/api/integrations.md`, section « Validated data feed ».

Ce que le flux contient : les agrégats des lots **validés et publiés** (jamais le provisoire), par indicateur, période, unité administrative ou point de suivi et catégorie, avec les **petits effectifs masqués**. Aucune soumission, aucune donnée personnelle.

## 1. Obtenir un jeton (plateforme)

1. Ouvrir **Administration › Flux de données validées** (menu Administration ; visible pour les administrateurs et les chefs de projet du projet choisi dans la barre de contexte).
2. Noter l'**adresse du flux** affichée en haut (`https://<hôte>/api/integrations/feed/<code du projet>`), bouton *Copier*.
3. **Créer un jeton partenaire** : nom de l'organisation, expiration (recommandé : un an), collections et niveaux autorisés (rien de coché = tout). Cocher *Accepter le jeton en paramètre d'adresse* **seulement** si le partenaire publie dans Power BI Service et ne peut pas poser d'en-tête (voir §4) ; sinon laisser décoché.
4. Copier le jeton (`mdpf_…`) : il n'est **affiché qu'une fois**. Le transmettre au partenaire par un canal sûr (jamais par un courriel contenant aussi l'adresse du flux). En cas de perte : *Révoquer* puis créer un nouveau jeton.
5. Le jeton se révoque à tout moment ; l'effet est immédiat.

## 2. Se connecter dans Power BI Desktop (partenaire)

1. **Obtenir des données › Flux OData** (OData feed). Coller l'adresse du flux (sans `/Aggregates` : la racine du service).
2. Authentification : choisir **Clé Web API** (Web API key) et coller le jeton. Power BI l'envoie en en-tête `Authorization: Bearer …`. Niveau : l'adresse complète du flux.
   - Si l'option Clé Web API n'apparaît pas pour un flux OData : utiliser **Obtenir des données › Web**, *Avancé*, ajouter l'en-tête `Authorization` avec la valeur `Bearer mdpf_…`, puis dans l'éditeur Power Query appliquer `OData.Feed` sur la réponse (requêtes prêtes dans `docs/powerbi/queries.m`).
3. Dans le navigateur, cocher **Indicators**, **Periods**, **Units**, **Sites**, **Aggregates** (et **Flows**, **Batches** au besoin). Charger.
4. Vérifier dans l'éditeur Power Query que `Aggregates` est bien typé : `PeriodStart`/`PeriodEnd` en date, `Value`/`Denominator` en nombre décimal, `Records` en entier, `Suppressed` en logique.
5. Pour un test sans Power BI : ouvrir dans un navigateur `…/feed/<code>/Aggregates?format=csv&$filter=Grain eq 'month'` avec l'en-tête (ou, si autorisé, `&key=mdpf_…`) : un fichier CSV lisible dans Excel (`Données › À partir du web` accepte aussi l'adresse CSV).

## 3. Modèle de données conseillé

Schéma en étoile (détail, mesures et requêtes : `docs/powerbi/README.md`, `docs/powerbi/model.json`) :

| Table | Rôle | Relation vers `Aggregates` |
|---|---|---|
| `Indicators` | dimension (libellés FR/EN, unité, type) | `Indicators[Code]` 1 → * `Aggregates[IndicatorCode]` |
| `Periods` | dimension temps (grain, début, fin, libellé, année, mois, semaine) | `Periods[Id]` 1 → * `Aggregates[PeriodId]` |
| `Units` | dimension géographique (région › district › commune) | `Units[Code]` 1 → * `Aggregates[UnitCode]` |
| `Sites` | dimension points de suivi | `Sites[Code]` 1 → * `Aggregates[SiteCode]` |
| `Aggregates` | table de faits | - |
| `Flows` | faits origine / destination (si le projet les expose) | mêmes dimensions |
| `Batches` | traçabilité des lots gelés (table isolée ou liée par `BatchCodes`) | - |

Règles : filtrer d'abord sur **un grain** (`Grain = "week"` ou `"month"`) et **un niveau** (`Level`) dans chaque visuel, sinon les totaux additionnent des niveaux et des grains différents. `Category = "*"` est le total d'un indicateur de ventilation ; les autres valeurs sont ses catégories. Ne jamais recalculer un ratio à partir de `Value`/`Denominator` d'une autre ligne : la plateforme fait foi. Les lignes `Suppressed = true` sont des cellules masquées volontairement (effectif trop faible) : les laisser vides, ne pas les estimer.

Mesures DAX de départ (dans `docs/powerbi/README.md`) : `Valeur` (somme de `Value` pour les comptes), `Effectif` (somme de `Records`), `Cellules masquées` (nombre de lignes `Suppressed`), `Dernière période`, `Lots` (concaténation distincte de `BatchCodes`).

## 4. Rafraîchissement planifié dans Power BI Service

1. Publier le rapport dans un espace de travail. Dans **Paramètres du modèle sémantique › Informations d'identification de la source de données**, renseigner à nouveau la clé (les identifiants ne voyagent pas avec le fichier). Si l'en-tête personnalisé est refusé par le service : utiliser un jeton créé **avec** l'option *Accepter le jeton en paramètre d'adresse* et une source `…/feed/<code>/Aggregates?key=mdpf_…` (voir `queries.m`, variante « clé en paramètre »). Le lien de page suivante renvoyé par la plateforme ne contient jamais la clé.
2. **Rafraîchissement planifié** : jusqu'à 8 fois par jour avec une licence Pro (48 avec Premium). Le flux répond avec `ETag`, `Last-Modified` et un cache serveur de 60 s : des rafraîchissements rapprochés ne coûtent rien à la plateforme. La limite de débit est de 120 requêtes par jeton et par minute (`FEED_RATE_LIMIT_PER_MINUTE`) ; un rapport normal en fait une dizaine par rafraîchissement.
3. Rappel sur les **licences** : partager un rapport dans Power BI Service demande une licence **Power BI Pro** pour l'auteur et pour chaque lecteur (ou une capacité Premium / Fabric pour des lecteurs gratuits). Ce coût relève de l'organisation qui publie ; la plateforme n'en dépend pas, et le même flux se lit dans Excel ou en CSV sans licence. Ce rappel n'est pas une recommandation d'achat.
4. Passerelle : aucune n'est nécessaire (le flux est public sur HTTPS, protégé par le jeton).

## 5. Vérifier côté plateforme

- **Administration › Flux de données validées** : chaque jeton affiche son dernier accès et son volume (requêtes servies, lignes) ; *Voir les derniers accès* liste collection, période demandée, lignes, durée et résultat (servi, refusé 401/403/429).
- **Administration › Journal d'audit** : `feed.token.create` et `feed.token.revoke` (qui, quand, quelle portée) ; `feed.read` une fois par jeton et par jour (résumé de la veille : requêtes, lignes, refus, par collection).
- Un partenaire qui obtient `401 token_expired` doit recevoir un nouveau jeton ; `403 scope_denied` signifie que sa portée ne couvre pas la collection ; `429` qu'il interroge trop souvent (vérifier la planification de son rafraîchissement).
- Un chiffre Power BI différent d'un chiffre de la plateforme : comparer sur le même grain, le même niveau et la même période ; vérifier `State` (validé ou publié) et `BatchCodes`. La plateforme fait foi (ADR-0029).

## 6. Dépannage

| Symptôme | Cause probable | Action |
|---|---|---|
| Power BI demande des identifiants en boucle | clé posée au mauvais niveau d'adresse | *Fichier › Options › Paramètres de la source de données*, supprimer l'entrée, recommencer en choisissant l'adresse du flux comme niveau |
| « Le flux OData n'est pas valide » | adresse pointant sur une collection au lieu de la racine | utiliser `…/feed/<code>` sans collection |
| Colonnes vides après chargement | portée du jeton sans le niveau demandé | vérifier la portée (niveaux) du jeton |
| `invalid_filter` | filtre OData avancé (`or`, fonctions) envoyé par un visuel | laisser Power BI charger la table entière (quelques milliers de lignes) et filtrer dans le modèle |
| Données « en retard » | les lots de la période ne sont pas encore validés | vérifier l'écran Validation ; le flux ne sert que validé et publié |
