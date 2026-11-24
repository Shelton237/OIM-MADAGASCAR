# Configurer les canaux de notification

**Qui** : administrateur de la plateforme (rôle `administrator`). **Décide** : Fabrice avec l'OIM pour tout canal payant (SMS, WhatsApp), son fournisseur et son plafond (CLAUDE.md §8). **Serveur** : Saturin, seulement pour l'e-mail (variables `SMTP_*`).

Principe (ADR-0021) : une seule passerelle. L'e-mail se configure sur le serveur ; Teams, webhook, SMS et WhatsApp se configurent dans **Administration › Notifications** et restent inactifs tant qu'ils ne sont pas activés. Les secrets ne sont jamais réaffichés : laisser un champ secret vide conserve la valeur enregistrée. Changer l'adresse (l'hôte) d'un fournisseur oblige à ressaisir ses secrets.

Après chaque configuration : bouton **Tester** (le message part dans la minute), puis **Journal des envois** (statut, coût, erreur ; jamais de contenu ni de numéro).

## 1. E-mail (SMTP du serveur)

1. Saturin renseigne dans `deploy/.env` : `SMTP_HOST`, `SMTP_PORT` (587 STARTTLS ou 465), `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`, `SMTP_SECURE=true` pour le port 465 (TLS implicite). Redémarrer le worker.
2. Dans la console, « Réglages généraux » doit afficher « configuré ». Cliquer **M'envoyer un e-mail de test**.
3. Tant que `SMTP_HOST` est vide, les e-mails restent en attente dans l'outbox (rien n'est perdu).

## 2. Microsoft Teams

1. Dans le canal Teams : **…** › **Workflows** › modèle « Publier dans un canal lorsqu'une requête webhook est reçue ». Copier l'URL générée (elle contient une signature : c'est un secret).
2. Console › **Ajouter un canal** › fournisseur « Microsoft Teams (Workflows) ». Nom, événements transmis (par défaut : alerte déclenchée, alerte escaladée, échec d'ingestion), coller l'URL dans le secret « URL du flux Teams », cocher **Canal actif**.
3. **Tester** : une carte « Message de test » doit apparaître dans le canal.

## 3. Webhook générique signé

Pour un outil tiers (ticketing, automate). Requête `POST` JSON : `{ id, event, source, priority, title, text, link, occurredAt }` (+ `items` pour un résumé), en-têtes `X-MDP-Event`, `X-MDP-Timestamp` (secondes Unix) et `X-MDP-Signature: sha256=<hex>` = HMAC-SHA256 du texte `"<X-MDP-Timestamp>.<corps brut>"` avec le secret de signature. Le récepteur doit vérifier la signature en temps constant et refuser un horodatage de plus de 5 minutes. URL en `https://` obligatoire.

## 4. SMS

Un seul fournisseur SMS actif par pays.

### 4a. API compatible Twilio
1. Chez le fournisseur : Account SID, Auth Token, numéro expéditeur (ou Messaging Service SID).
2. Console › fournisseur « SMS – API compatible Twilio » : URL de l'API (par défaut `https://api.twilio.com`, à changer pour un fournisseur compatible), Account SID, expéditeur, coût par segment (unités), secret « Auth token ».
3. Accusés de livraison : le worker indique à chaque envoi l'URL `https://<plateforme>/api/core/notifications/webhooks/twilio/<id du canal>` ; la signature `X-Twilio-Signature` est vérifiée avec l'Auth Token sur cette URL publique (`APP_BASE_URL` doit être exacte).

### 4b. BEFIANA (Madagascar)
Le plus simple pour Madagascar : une seule valeur à saisir.
1. Dans le compte BEFIANA (sms.mg) : copier la **clé API**. C'est la même clé que celle d'une intégration existante de l'API « smsko » v1.
2. Console › **Ajouter un canal** › fournisseur « SMS – BEFIANA (Madagascar) ». Laisser l'URL de l'API (`https://api.befiana.cloud`), indiquer le coût par segment (en ariary, d'après le tarif du compte) pour que le plafond mensuel ait un sens, coller la clé dans le secret « Clé API BEFIANA », cocher **Canal actif**.
3. **Tester** : le SMS arrive sur le numéro vérifié de l'administrateur.

À savoir : seuls les numéros de Madagascar (`+261 3x …`) sont acceptés, tout autre numéro échoue avec `befiana_unsupported_number` sans appeler le fournisseur ; l'expéditeur affiché est celui approuvé pour le compte BEFIANA (un nom propre à l'OIM ou au ministère se demande à BEFIANA, avec leur propre compte) ; il n'y a pas d'accusé de livraison, le journal indique seulement que BEFIANA a accepté le message ; un texte accentué coûte plus de segments.

### 4c. Agrégateur local (HTTP JSON)
Pour un agrégateur malgache (Orange, Telma, Airtel ou un intermédiaire) sans écrire de code :
- **URL** `https://…` et méthode `POST` ou `PUT` ;
- **En-têtes** (JSON), par exemple `{"Authorization": "Bearer {{secret}}"}` ; `Host`, `Cookie` et `X-Forwarded-*` sont refusés à l'envoi ;
- **Corps** (modèle JSON), par exemple `{"to": "{{to}}", "from": "{{from}}", "message": "{{text}}"}`. Variables : `to` (E.164), `from`, `text`, `title`, `link`, `secret`. Les valeurs sont échappées : le modèle doit rester un JSON valide (contrôlé à l'enregistrement) ;
- **Chemin de l'identifiant** dans la réponse (par exemple `data.id`) pour le journal ;
- secret « Clé de l'API ».

## 5. WhatsApp Cloud API (Meta)

1. **Compte** : Meta Business vérifié, application « WhatsApp » dans developers.facebook.com, numéro de téléphone ajouté (noter son **Phone number ID**).
2. **Jeton permanent** : utilisateur système dans Business Settings avec les droits `whatsapp_business_messaging` et `whatsapp_business_management` ; générer un jeton sans expiration. Noter l'**App secret** (Paramètres de l'application › De base).
3. **Modèles** : les messages envoyés à l'initiative de la plateforme doivent utiliser des **modèles approuvés** (catégorie « Utility » pour les alertes et le workflow, « Authentication » pour le code de vérification). Exemple `mdp_alerte` (fr) : « MDP : {{1}}. Détails : {{2}} ». Attendre l'approbation avant d'activer.
4. Console › fournisseur « WhatsApp Cloud API (Meta) » : version de l'API (`v21.0`), Phone number ID, secrets (jeton d'accès, App secret, jeton de vérification choisi librement), puis les **modèles**, sans écrire de JSON :
   - **Modèle approuvé pour les alertes** : le nom du modèle (par exemple `mdp_alerte`). Il sert aux alertes déclenchées, rappelées et escaladées, et au message de test. Il doit avoir deux variables, le titre puis le lien : « MDP : {{1}}. Détails : {{2}} ».
   - **Langue du modèle** : `fr` (ou `auto` pour suivre la langue de chaque utilisateur, avec un modèle approuvé par langue sous le même nom).
   - **Modèle du code de vérification** (facultatif) : modèle « Authentication » avec bouton de copie.
   - **Réglages avancés** (repliés) : un JSON par événement pour ajouter un modèle à un autre événement ou remplacer celui d'un événement précis, par exemple `{ "report_ready": { "name": "mdp_rapport", "language": "fr", "params": ["title", "link"] } }`. Paramètres possibles : `title`, `text`, `link`, `code`, `project`, `severity`, `event`, `name`. Ce qui est saisi ici l'emporte sur les champs guidés.
   Un événement sans modèle échoue (et passe au canal suivant s'il est critique).
5. **Webhook des statuts** : dans l'application Meta › WhatsApp › Configuration, URL de rappel `https://<plateforme>/api/core/notifications/webhooks/whatsapp/<id du canal>` (affichée dans la fiche du canal), jeton de vérification = celui saisi ; s'abonner au champ `messages`. Les requêtes sont vérifiées par `X-Hub-Signature-256` (App secret). Seuls les statuts de livraison sont lus ; les réponses des utilisateurs sont ignorées.

## 6. Coûts, plafonds, heures calmes, escalade

- **Plafond mensuel** (unités) par canal : coût estimé avant chaque envoi (segments SMS × coût unitaire ; 1 message WhatsApp × coût unitaire). Plafond atteint : envois arrêtés jusqu'au mois suivant (fuseau du pays), messages annulés (`monthly_cap_reached`, les critiques passent au canal suivant), un e-mail aux administrateurs une fois par mois et par canal. Fixer le plafond avec Fabrice d'après le devis du fournisseur.
- **Heures calmes** par canal (par exemple 21:00–07:00, `Indian/Antananarivo`) : les messages non critiques sont reportés à la fin de la plage.
- **Escalade** (réglages généraux) : délai en minutes après lequel une alerte critique non prise en charge est envoyée aux chefs de projet ; vide = désactivée. **Heure du résumé quotidien** : heure locale d'envoi des résumés.

## 7. Consentement et numéros (données personnelles)

- Chaque utilisateur ajoute lui-même son numéro dans **Mes notifications** (menu utilisateur), coche le consentement (horodaté) et saisit le code reçu (6 chiffres, 10 minutes, 5 essais). Un administrateur ne peut ni voir ni saisir le numéro d'un autre.
- Retrait du consentement : numéro effacé, dates conservées comme preuve, messages en attente annulés. **Supprimer** efface tout.
- Les numéros sont chiffrés en base et n'apparaissent dans aucun journal ni dans l'audit.
- Pour tester un canal SMS ou WhatsApp, l'administrateur doit d'abord vérifier son propre numéro.

## 8. En cas de problème

| Symptôme | Cause probable | Action |
|---|---|---|
| Journal : `channel_not_configured` | canal désactivé ou supprimé | réactiver, ou ignorer (les critiques sont passés à l'e-mail) |
| `http_401` / `http_403` | jeton ou secret invalide, expiré | ressaisir le secret |
| `befiana_unsupported_number` | numéro hors de Madagascar | rien : le repli vers l'e-mail s'applique aux critiques |
| `befiana_rejected` | BEFIANA a refusé le message (crédit épuisé, numéro refusé) | vérifier le solde du compte BEFIANA |
| `outbound_refused (private_address)` | l'URL (ou le nom résolu) désigne une adresse privée, locale ou réservée | utiliser l'adresse publique du fournisseur ; un agrégateur interne doit être listé par Saturin dans `OUTBOUND_ALLOWED_PRIVATE_HOSTS` |
| `outbound_refused (redirect)` | le fournisseur répond par une redirection (3xx), jamais suivie | saisir l'URL finale indiquée par le fournisseur |
| `outbound_refused (dns_failed)` / `(insecure_scheme)` | nom introuvable, ou URL en `http` | corriger l'URL (HTTPS obligatoire) |
| `http_json_forbidden_header:<nom>` | en-tête `Host`, `Cookie` ou `X-Forwarded-*` dans la configuration | retirer cet en-tête |
| `whatsapp_template_missing:<événement>` | pas de modèle pour cet événement | ajouter le modèle approuvé dans le JSON |
| `http_400 (132001)` (WhatsApp) | modèle inexistant ou langue non approuvée | vérifier nom et langue chez Meta |
| `monthly_cap_reached` | plafond atteint | relever le plafond (décision de Fabrice) |
| `no_verified_contact` | l'utilisateur n'a pas de numéro vérifié ou a retiré son consentement | rien : le repli vers l'e-mail s'applique aux critiques |
| E-mails `pending` sans fin | `SMTP_HOST` vide | Saturin configure `SMTP_*` |
