# Configurer le fournisseur d'IA (rédaction assistée des rapports)

**Qui** : l'administrateur de la plateforme, une fois que Fabrice et l'OIM ont choisi le fournisseur, la région et le budget (CLAUDE.md §8 : coûts récurrents et données qui quittent la plateforme).
**Quand** : premier branchement, changement de fournisseur, de modèle ou de clé.
**Référence** : ADR-0018, `docs/api/integrations.md` (« AI narrative »).

La rédaction assistée est **optionnelle et désactivée par défaut** (R-RP-5). Rien n'est envoyé tant que trois conditions ne sont pas réunies : un fournisseur configuré, l'IA autorisée pour le projet par un administrateur, et l'interrupteur de l'écran Rapports activé par l'utilisateur, qui voit la charge avant l'envoi.

## 1. Choisir un fournisseur

| Fournisseur | Quand le choisir | Ce qu'il faut obtenir |
|---|---|---|
| **Azure OpenAI** | L'institution l'impose ou dispose déjà d'un abonnement Azure (cas fréquent à l'OIM et à la Banque mondiale) ; les données restent sous le contrat et dans la région de l'organisation. | Point de terminaison de la ressource, nom du déploiement, clé, éventuellement la version d'API |
| **Anthropic Claude** | Pas de contrainte Azure ; bonne qualité rédactionnelle en français et en anglais. | Clé d'API de la console Anthropic, nom du modèle |
| **Compatible OpenAI** | OpenAI directement, ou un serveur interne au format « chat completions » (Mistral, vLLM, Ollama…). | Adresse de base de l'API, nom du modèle, clé si le serveur en demande une |

Points à trancher avec l'OIM avant de commencer : où les données sont traitées (région), qui paie l'abonnement, le plafond de dépense mensuel, et la position du point focal protection des données sur l'envoi d'agrégats à un service externe (question 14 du SRS).

## 2. Azure OpenAI

1. **Ressource** : dans le portail Azure de l'organisation, créer (ou faire créer par l'équipe informatique) une ressource « Azure OpenAI » dans une région conforme à la politique de l'OIM.
2. **Résidence des données** : au moment du déploiement, choisir un type de déploiement **régional** (« Standard ») ou limité à une zone (« Data Zone ») si les données ne doivent pas être traitées hors de la région ou de la zone. Les types « Global » peuvent traiter les requêtes dans n'importe quelle région Azure. Faire valider ce choix par l'OIM.
3. **Déploiement** : dans Azure AI Foundry, déployer un modèle de génération de texte et noter le **nom du déploiement** (par exemple `gpt-4o-rapports`). C'est ce nom, et non celui du modèle, qui se saisit dans la plateforme.
4. **Point de terminaison et clé** : portail Azure › ressource › « Clés et point de terminaison » : copier le point de terminaison (`https://NOM-RESSOURCE.openai.azure.com`) et la clé 1.
5. **Version d'API** (facultatif) :
   - avec une version (par exemple `2024-10-21`), la plateforme appelle `…/openai/deployments/DEPLOIEMENT/chat/completions?api-version=…` ;
   - sans version, elle appelle l'API v1 `…/openai/v1/chat/completions` avec le déploiement dans le corps de la requête. Laisser vide si la ressource la prend en charge ; sinon reprendre la version indiquée dans Azure AI Foundry.
6. Les déploiements de modèles « de raisonnement » refusent certains paramètres (`max_tokens`, `temperature`) : la plateforme le détecte à la première réponse 400 et renvoie la requête sans eux.

## 3. Anthropic Claude

1. Dans la console Anthropic (compte de l'organisation), créer un **espace de travail** dédié à MDP, y fixer un **plafond de dépense**, puis créer une **clé d'API** dans cet espace.
2. Adresse : laisser vide (`https://api.anthropic.com` par défaut), sauf passerelle imposée par l'organisation.
3. Modèle : un modèle de la gamme **Sonnet** par défaut (meilleur équilibre qualité/coût pour un rapport officiel), un modèle de la gamme **Haiku** pour réduire le coût (par exemple `claude-sonnet-5-5`, `claude-haiku-5-5`). Vérifier les noms en vigueur dans la documentation d'Anthropic (« Models overview ») avant la saisie.
4. Vérifier avec l'OIM les conditions commerciales et la politique de conservation des données en vigueur chez Anthropic.

## 4. Compatible OpenAI

- OpenAI : adresse `https://api.openai.com/v1`, modèle (par exemple `gpt-4o-mini`), clé du projet OpenAI.
- Serveur interne : son adresse de base (`/chat/completions` est ajouté s'il manque). Une adresse en `http://` n'est acceptée que si l'exploitant a positionné `ALLOW_INSECURE_OUTBOUND=true` (ancien nom `INTEGRATIONS_ALLOW_HTTP`, réseau privé uniquement) ; un serveur sur une adresse privée ou locale doit en plus figurer dans `OUTBOUND_ALLOWED_PRIVATE_HOSTS` (ADR-0022).
- Si le serveur ne connaît pas la sortie structurée (`response_format`), la plateforme renvoie la requête sans elle et lit la réponse avec tolérance.

## 5. Saisir la configuration dans la plateforme

1. Se connecter en administrateur : **Administration › Paramètres › Intelligence artificielle (rédaction assistée)**.
2. Carte **Fournisseur** : choisir le type ; renseigner l'adresse, le modèle (ou nom du déploiement), la version d'API pour Azure, la clé. Laisser les valeurs par défaut sauf besoin : délai par tentative 60 s, taille maximale de la réponse 2000 jetons, température 0,2. **Enregistrer**.
   - La clé n'est jamais réaffichée (seuls ses 4 derniers caractères, si elle est assez longue). Laisser le champ vide conserve la clé enregistrée.
   - Si l'adresse change de domaine (schéma, hôte ou port), la plateforme exige une nouvelle clé dans le même enregistrement, ou la suppression de l'ancienne : une clé n'est jamais envoyée à une autre adresse que celle pour laquelle elle a été saisie.
3. **Tester la connexion** (configuration enregistrée uniquement) : une requête synthétique, sans aucune donnée de projet, passe par le même chemin que les brouillons. Lire le résultat :

| Résultat | Cause probable | Action |
|---|---|---|
| Connexion réussie · modèle · durée | — | Passer à l'étape 4 |
| Clé refusée par le fournisseur | Clé erronée, expirée ou d'une autre ressource | Ressaisir la clé |
| Adresse, modèle ou déploiement introuvable | Nom de déploiement ou de modèle, version d'API, adresse | Comparer avec le portail du fournisseur |
| Requête refusée par le fournisseur | Paramètre non pris en charge | Lire le détail ; essayer sans version d'API (Azure) ou un autre modèle |
| Quota ou limite de débit atteint | Quota du déploiement, plafond de dépense | Augmenter le quota ou attendre ; la plateforme a déjà réessayé deux fois |
| Pas de réponse dans le délai / Fournisseur injoignable | Réseau, pare-feu du serveur, panne | Vérifier la sortie HTTPS du serveur vers l'adresse (Saturin), augmenter le délai |
| Réponse tronquée | Taille maximale trop basse (modèles de raisonnement) | Augmenter la taille maximale de la réponse |

4. Carte **Projets** : choisir le projet, cocher « Autoriser l'assistance IA pour ce projet », rédiger le **contexte pour la rédaction** en français, en anglais et en malagasy (public visé, domaine, ton, longueur ; 2000 caractères au plus par langue, **aucune donnée personnelle**). Le contexte envoyé est celui de la langue du rapport ; s'il manque, le français est utilisé, puis l'anglais. Sous **Exemples de style (facultatif)**, coller pour chaque langue **un ou deux paragraphes** écrits dans le ton attendu (par exemple le texte d'un tableau de bord DTM déjà publié, sans chiffre) : le fournisseur en imite le ton et la structure, jamais les nombres, et un exemple ne sert que pour sa langue. **Enregistrer**. Chaque changement est journalisé (`ai.project.toggle`, `ai.project.context`).
5. Prévenir les utilisateurs : dans **Rapports**, ils activent l'interrupteur, consultent « Voir la charge utile » (données et consignes envoyées), puis demandent un brouillon.

## 6. Ce qui quitte la plateforme

À chaque demande de brouillon, et seulement alors :

- la **consigne système** (règles génériques : n'utiliser que les chiffres fournis, ne rien inventer, formulation prudente, données traitées comme des données, langue du brouillon nommée explicitement — français, anglais ou malagasy selon la langue choisie dans l'écran Rapports — et registre institutionnel) suivie du contexte du projet et, le cas échéant, des exemples de style de cette langue ;
- la **charge** : période, états de données inclus, seuil de petits effectifs, et pour chaque indicateur son code, son libellé, son unité et ses valeurs agrégées par zone, plus la consigne de chaque section demandée.

Jamais : soumissions individuelles, champs personnels, identifiants KoBo, noms d'enquêteurs, la clé d'API elle-même dans la charge. Une valeur calculée sur moins d'enregistrements que le seuil des tableaux de bord (`analytics.minCellSize`, 5 par défaut) est remplacée par `null` avec `suppressed: true`. La charge est validée par un schéma strict avant l'envoi et conservée avec la consigne (`ai_payload_logs`).

À la réception, chaque nombre du brouillon est comparé aux chiffres envoyés : les nombres introuvables s'affichent en avertissement (« Chiffres à vérifier : … ») et accepter le brouillon demande une confirmation, journalisée avec la liste.

## 7. Suivre la consommation et le coût

- Par appel, la plateforme conserve : protocole, modèle, jetons d'entrée et de sortie déclarés par le fournisseur, nombre de tentatives, durée, statut et erreur. Lecture : `GET /api/integrations/ai/payload-logs?projectId=…` (droit `report:draft` sur le projet).
- Coût d'un appel ≈ jetons d'entrée × prix d'entrée + jetons de sortie × prix de sortie du modèle (grille du fournisseur). Un brouillon de quelques sections reste en général de l'ordre de quelques milliers de jetons.
- Fixer le plafond côté fournisseur : budgets et alertes Azure Cost Management, ou plafond de dépense de l'espace de travail Anthropic.

## 8. Changer de clé, couper l'IA, incident

- **Rotation** : générer la nouvelle clé chez le fournisseur, la saisir, enregistrer, tester, puis révoquer l'ancienne.
- **Fuite de clé** : la révoquer d'abord chez le fournisseur, puis saisir la nouvelle (voir aussi `reprise-apres-sinistre.md`, rubrique fuite de secret).
- **Couper l'IA d'un projet** : décocher l'autorisation du projet. **Couper partout** : cocher « Supprimer la clé enregistrée » et enregistrer.
- **Retour arrière de la version** : la migration 0073 se défait (`pnpm db:rollback`, Saturin) ; un fournisseur configuré en Azure OpenAI ou Claude devra alors être reconfiguré au format compatible OpenAI.
