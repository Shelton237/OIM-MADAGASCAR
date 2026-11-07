# Comptes et accès : vérification en deux étapes (second facteur)

Qui : chaque utilisateur pour son propre compte ; l'administrateur de la plateforme pour les réinitialisations ; Fabrice avec l'OIM pour la liste des rôles obligés et le délai de grâce. Référence : ADR-0028, `docs/api/users.md` (« Second factor »).

## 1. Ce que c'est

Après le mot de passe, la plateforme demande un code à 6 chiffres produit par une application d'authentification sur le téléphone (Microsoft Authenticator, Google Authenticator, Aegis, FreeOTP… toute application TOTP). Le code change toutes les 30 secondes et ne sert qu'une fois. Aucun SMS, aucun coût, fonctionne hors ligne.

Rôles pour lesquels c'est **obligatoire** (variable `MFA_REQUIRED_ROLES` du serveur ; **vide par défaut depuis le 7 nov. 2026, décision de Fabrice : personne n'est obligé** ; avant les données réelles, y mettre tous les rôles) : à la première connexion après la mise en service, l'utilisateur voit une bannière et dispose de `MFA_GRACE_DAYS` jours (7 par défaut) pour activer la vérification ; ensuite, toute page le renvoie vers l'activation tant qu'elle n'est pas faite. Pour les autres rôles, l'activation est possible et recommandée.

## 2. Activer la vérification (utilisateur)

1. Installer une application d'authentification sur le téléphone.
2. Dans la plateforme : menu utilisateur (initiales en haut à droite) › **Sécurité du compte** › **Activer la vérification en deux étapes**.
3. Dans l'application : « Ajouter un compte », scanner le code QR affiché (ou saisir la clé en texte, paramètres : TOTP, SHA-1, 6 chiffres, 30 s). Le compte apparaît sous le nom `MDP` (`MFA_ISSUER`) suivi de l'adresse e-mail.
4. Saisir le code à 6 chiffres affiché par l'application, puis **Confirmer et activer**.
5. **Conserver les 10 codes de récupération** affichés une seule fois (gestionnaire de mots de passe, coffre, papier dans un lieu sûr ; jamais dans le téléphone lui-même). Chaque code permet une connexion sans l'application.

Les autres sessions ouvertes de l'utilisateur sont fermées à l'activation.

À chaque connexion : mot de passe, puis code. Case « Se souvenir de cet appareil pendant 30 jours » : le code n'est plus demandé sur ce navigateur pendant 30 jours ; ne pas cocher sur un poste partagé. Les appareils mémorisés se listent et s'oublient depuis Sécurité du compte.

## 3. Code refusé

- Vérifier que l'heure du téléphone est **automatique** (réseau) : un décalage de plus de 30 secondes fait refuser les codes.
- Un code déjà utilisé n'est jamais accepté une seconde fois : attendre le suivant.
- Après trop de tentatives (même limite que le mot de passe), attendre quelques minutes.
- La session intermédiaire dure 5 minutes : au-delà, recommencer la connexion.

## 4. Téléphone perdu, changé ou application supprimée

**L'utilisateur a encore un code de récupération** : à l'écran du code, « Utiliser un code de récupération », saisir un code non utilisé, puis aller dans Sécurité du compte : « Nouveaux codes de récupération » (un code de l'application est demandé ; si l'application est perdue, désactiver puis réactiver avec le nouveau téléphone — ou demander la réinitialisation ci-dessous si le rôle rend le facteur obligatoire, la désactivation étant alors refusée).

**Plus aucun code** : réinitialisation par un administrateur.

1. L'administrateur **vérifie l'identité** du demandeur par un autre canal que l'e-mail de la demande (appel sur un numéro connu, visioconférence, responsable hiérarchique). Ne jamais réinitialiser sur une simple demande écrite.
2. Administration › Utilisateurs et rôles › ligne de l'utilisateur › bouton **MFA** › confirmer. Effet : application, codes de récupération et appareils mémorisés supprimés, toutes les sessions fermées, délai de grâce relancé, e-mail automatique à l'utilisateur, événement `user.mfa_reset` dans le journal d'audit.
3. L'utilisateur se reconnecte avec son mot de passe seul (si celui-ci est aussi perdu : réinitialiser d'abord le mot de passe, bouton **Mot de passe**), puis refait la section 2.

Un utilisateur qui reçoit l'e-mail « Vérification en deux étapes réinitialisée » sans l'avoir demandé doit prévenir immédiatement un administrateur : vérifier le journal d'audit (action `user.mfa_reset`, acteur, IP) et, en cas de doute, désactiver le compte le temps de comprendre.

## 5. Régler l'obligation (Saturin, sur décision de Fabrice avec l'OIM)

Variables d'environnement du serveur (`deploy/.env`, reprises par `docker-compose.prod.yml`), prise en compte au redémarrage des conteneurs `web` et `worker` :

| Variable | Défaut | Effet |
|---|---|---|
| `MFA_REQUIRED_ROLES` | vide (avant les données réelles : `administrator,project_manager,country_analyst,hq_reviewer,regional_reviewer`) | Rôles obligés, séparés par des virgules ; un nom inconnu de la version en cours est ignoré ; vide = personne n'est obligé |
| `MFA_GRACE_DAYS` | `7` | Jours entre la première connexion qui constate l'obligation et le blocage ; `0` = blocage immédiat |
| `MFA_TRUSTED_DEVICE_DAYS` | `30` | Durée d'un appareil mémorisé |
| `MFA_ISSUER` | `MDP` | Nom affiché dans l'application d'authentification |

Réduire le délai ou ajouter un rôle ne rouvre pas le délai des utilisateurs déjà comptés ; une réinitialisation par un administrateur, si. L'horloge du serveur doit être à l'heure (NTP) : un serveur décalé refuserait tous les codes.

## 6. Vérifier que tout fonctionne (après déploiement)

1. Se connecter avec un compte de test, activer la vérification, se déconnecter, se reconnecter : le code est demandé ; un mauvais code est refusé ; le bon code passe ; le même code resaisi est refusé.
2. Cocher « Se souvenir de cet appareil », se déconnecter, se reconnecter : pas de code ; oublier l'appareil depuis Sécurité du compte : le code est à nouveau demandé.
3. Utiliser un code de récupération : accepté une fois, refusé la seconde.
4. Avec un administrateur, réinitialiser le compte de test : e-mail reçu (SMTP configuré), connexion par mot de passe seul, bannière de délai de grâce.
5. Journal d'audit : les événements `auth.mfa_*` et `user.mfa_reset` sont présents et ne contiennent ni secret ni code.
