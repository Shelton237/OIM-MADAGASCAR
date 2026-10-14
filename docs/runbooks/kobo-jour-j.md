# Mise en service KoBo (jour J) avec le compte de l'OIM

Procédure suivie par un administrateur de la plateforme, dans la console (Administration), le jour du raccordement au compte KoboToolbox réel de l'OIM. Aucune commande serveur n'est nécessaire. Contrat technique : `docs/api/ingestion.md`.

## Avant de commencer

- Un compte KoBo **de service** (pas un compte personnel) avec lequel les projets à suivre sont partagés, au moins en lecture des soumissions (« View submissions »). Un formulaire non partagé apparaîtra en erreur « le jeton n'a pas accès à ce formulaire » (HTTP 403), sans bloquer les autres.
- Le serveur KoBo du compte : `https://kf.kobotoolbox.org` (serveur mondial) ou `https://eu.kobotoolbox.org` (serveur européen), ou l'adresse d'une instance propre à l'OIM.
  Une instance interne (adresse privée, réseau de l'OIM) doit être autorisée par Saturin : nom d'hôte dans `OUTBOUND_ALLOWED_PRIVATE_HOSTS` (`deploy/.env`), sinon la plateforme refuse l'adresse (« Adresse refusée », ADR-0022). HTTPS obligatoire ; les redirections ne sont pas suivies : saisir l'adresse finale.
- Le jeton API de ce compte : dans KoBo, *Paramètres du compte > Sécurité > Clé API*. Il se transmet de la main à la main, jamais par courriel en clair ni dans un ticket.
- En production, `APP_BASE_URL` doit être l'adresse publique HTTPS de la plateforme : elle sert à construire l'URL du webhook affichée dans la console.
- Si `KOBO_WEBHOOK_SECRET` vaut `not-configured` (valeur de modèle), c'est normal : cette valeur est toujours refusée. Le secret sera généré dans la console (étape 3).

## 1. Configurer le connecteur

*Administration > Connecteur KoBo > Configurer le connecteur.*

1. Saisir l'URL du serveur (sans chemin, par exemple `https://kf.kobotoolbox.org`) et coller le jeton. Changer de serveur (autre schéma, hôte ou port) demande de recoller le jeton dans la même modification : l'ancien jeton n'est jamais envoyé au nouveau serveur.
2. Laisser l'intervalle de rattrapage à 15 minutes, saisir les destinataires des alertes (équipe IM de l'OIM).
3. Enregistrer. L'état passe à **À tester** : rien n'est encore appelé.

## 2. Tester la connexion

Cliquer sur **Tester la connexion**.

| Résultat | Signification | Action |
|---|---|---|
| Connecté | Le jeton est accepté | Continuer |
| Jeton refusé | KoBo répond 401 : jeton faux, expiré ou d'un autre serveur | Vérifier le serveur (kf/eu), recopier le jeton, enregistrer, retester |
| Erreur | Serveur injoignable, erreur KoBo | Vérifier l'URL et l'accès sortant HTTPS du serveur, retester |

La date de dernière vérification et la dernière erreur s'affichent sous l'état. Tant que l'état n'est pas « Connecté », le rattrapage automatique ne fait aucun appel et n'envoie aucune alerte.

## 3. Générer le secret du webhook

Sur la même page, carte **Notifications en temps réel (REST Service KoBo)** : cliquer sur **Générer le secret**.

- Le secret s'affiche **une seule fois** : le copier immédiatement (bouton Copier) dans le gestionnaire de mots de passe de l'équipe.
- À partir de là, seul ce secret est accepté ; la variable `KOBO_WEBHOOK_SECRET` n'est plus prise en compte.
- Renouveler le secret plus tard invalide l'ancien immédiatement : il faut alors mettre à jour chaque REST Service dans KoBo.

## 4. Découvrir et associer les formulaires

*Administration > Formulaires KoBo > Actualiser depuis KoBo.*

1. Les projets visibles par le compte de service apparaissent, non associés.
2. Pour chaque formulaire suivi, choisir le **Projet** de la plateforme.
3. Pièces jointes : laisser **Référencer seulement** (la copie dans la plateforme n'est pas encore disponible).

## 5. Configurer chaque formulaire

Bouton **Configurer** sur la ligne du formulaire.

1. **Synchroniser le schéma** : lit le questionnaire dans KoBo (questions, libellés, versions).
2. **Correspondance des champs** : pour chaque rôle (date de l'événement, région, district, commune, lieu, site, coordonnées GPS, effectif), choisir la question correspondante ; la recherche porte sur le libellé et le nom de la question. Ajouter les **attributs agrégés** utilisés par les indicateurs (par exemple `sex`, `ageGroup`, `nationality`).
3. **Champs personnels exclus** : cocher les questions nominatives (nom, téléphone, numéro de pièce d'identité…). Elles sont supprimées avant tout stockage (R-NF-15). Le faire **avant** le premier rattrapage : une exclusion ne vaut que pour les données reçues après son enregistrement.
4. **Enregistrer la correspondance.** Une valeur refusée par le serveur est signalée à côté du champ.

## 6. Brancher le REST Service dans KoBo

Pour chaque formulaire, dans KoBo : *projet > Paramètres > REST Services > Enregistrer un service*.

| Champ KoBo | Valeur |
|---|---|
| Nom | `MDP` (libre) |
| URL du point de terminaison | l'URL affichée dans le panneau du formulaire, de la forme `https://<plateforme>/api/ingestion/webhook?asset=<uid du formulaire>` |
| Type | JSON |
| En-tête HTTP personnalisé | nom `x-mdp-webhook-secret`, valeur : le secret de l'étape 3 |

Le paramètre `asset` identifie le formulaire ; à défaut, la plateforme utilise le champ `_xform_id_string` de la soumission.

## 7. Récupérer l'historique et vérifier

1. Dans le panneau du formulaire : **Rattrapage complet** (confirmation demandée). Toutes les soumissions existantes sont relues, sans doublon.
2. *Connecteur KoBo > Journal d'ingestion* : vérifier les lignes « Réussi » ; filtrer « Échecs seulement » pour repérer un problème.
3. Envoyer une soumission de test depuis KoBo (Enketo) : elle doit apparaître dans le journal avec l'origine `webhook` en moins d'une minute, et l'indicateur « Réception » doit passer à « Notifications reçues récemment ».
4. *Administration > Référentiel géographique* : traiter les lieux en quarantaine (noms non reconnus).
5. Si la correspondance est modifiée après coup : **Retraiter** pour l'appliquer aux soumissions déjà stockées.

## En cas de problème

| Symptôme | Cause probable |
|---|---|
| Journal : 401 sur le webhook | Secret absent ou différent dans le REST Service KoBo, ou secret renouvelé depuis |
| Formulaire en erreur « pas accès » (403) | Le projet KoBo n'est pas partagé avec le compte de service |
| État « Jeton refusé » après fonctionnement normal | Jeton révoqué ou régénéré dans KoBo : saisir le nouveau, puis tester |
| « KoBo limite le nombre d'appels » | Quota du serveur KoBo : la plateforme respecte le délai demandé (jusqu'à 60 s) puis le rattrapage planifié reprend |
| Aucune notification mais les données arrivent | Le REST Service n'est pas configuré ou échoue : le rattrapage (toutes les 15 min) compense ; vérifier l'historique du REST Service dans KoBo |
