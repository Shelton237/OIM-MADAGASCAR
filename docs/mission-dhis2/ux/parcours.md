# Console DHIS2 — quatre parcours guidés

Révision du 14 novembre 2026, agent `ux-product-designer`. Statut : **proposition**, à valider par `design-system` (composants, jetons) et `frontend` (faisabilité) avant implémentation, puis par la DG. Tâches : MDH-04 (parcours A), MDH-05 (B), MDH-06 (C), MDH-08 (D). Défauts de départ : `etat-actuel.md`. Textes : `microcopie.md`. Critères : `criteres-acceptation.md`.

Conventions de ce document :

- **Route existante** = présente dans `apps/web/app/api/(integrations)/integrations/` et décrite dans `docs/api/integrations.md`.
- **Route à créer (workflow-reports)** = n'existe pas ; le frontend n'implémente pas l'élément tant qu'elle n'est pas livrée, ou affiche l'état « non vérifié » prévu ici.
- Aucun UID, aucune URL, aucun nom d'instance réels : les exemples des maquettes sont **synthétiques** (`https://dhis2-labo.exemple.invalid`, `aBcDeFgHiJ1`).
- Aucune décision de l'OIM ou du ministère n'est supposée : les points concernés renvoient à `../DECISIONS.md` (EXT-xx).

---

## 0. Principes communs

### 0.1 Architecture de l'écran

La carte unique actuelle est remplacée par trois niveaux :

```
Administration ▸ Export sortant
│
├─ Liste des cibles                      /admin/export            (proposition d'URL, frontend décide)
│     ├─ « Nouvelle cible » ─────────────▶ Assistant de connexion  /admin/export/new          (parcours A)
│     └─ une cible ──────────────────────▶ Fiche de la cible       /admin/export/[id]?tab=…
│                                             ├─ Connexion        (A, après création)
│                                             ├─ Correspondances  (B)
│                                             ├─ Prévalidation    (C)
│                                             └─ Échanges         (D) ─▶ Détail d'un échange
```

Une seule préoccupation par onglet. Composant existant : `Tabs` (`features/shell/ui/Tabs.tsx`). L'onglet est dans l'URL (retour arrière et lien partageable).

### 0.2 Qui voit quoi

Rôles et droits réels (`packages/shared/src/permissions.ts`) ; « responsable technique » n'est pas un rôle de la plateforme : **hypothèse** = compte administrateur. Toute autre répartition (par ex. un analyste qui déclenche un envoi réel) relève de EXT-09.

| Élément | Administrateur (`connector:manage`) | Analyste pays, chef de projet (`export:run` sur le projet) | Validateur siège / régional |
|---|---|---|---|
| Liste des cibles | Toutes | Cibles de ses projets (lecture) — `GET /export-targets` le permet déjà | Pas d'accès |
| Assistant, onglet Connexion (modifier) | Oui | Non : fiche en lecture seule (nom, hôte de l'URL, type de période, nombre de correspondances) | — |
| Onglet Correspondances | Lecture et écriture | **Absent** (l'API `GET …/mappings` exige `connector:manage`) ; seul le compteur `mappingCount` est montré | — |
| Onglet Prévalidation, simulation | Oui | Oui | — |
| Envoi réel | Oui si la cible l'autorise | Oui si la cible l'autorise (droit actuel de l'API) — **à confirmer EXT-09** | — |
| Onglet Échanges, détail, téléchargement de la charge | Oui | Oui (projets autorisés) | — |
| Réessayer | Oui | Oui (droit actuel de l'API) — **à confirmer EXT-09** | — |
| Activer les envois réels (`liveEnabled`) | Oui, avec confirmation renforcée | Non | — |

Règle d'affichage : un contrôle non autorisé est **absent**, pas grisé, sauf quand le grisé informe (envoi réel désactivé par la cible : bouton grisé + raison liée par `aria-describedby`). Le serveur reste l'autorité (403 traité en état d'erreur « Droits insuffisants »).

### 0.3 Règles transverses

1. **Progressif** : étapes numérotées « Étape 2 sur 4 », un seul bouton primaire par écran, options avancées repliées (« Paramètres avancés »).
2. **Rien de deviné** : aucune correspondance proposée par ressemblance de nom, aucun UID prérempli, aucune valeur par défaut qui engage DHIS2 sans être affichée.
3. **Aperçu avant envoi** : aucun envoi réel n'est proposé sans simulation visible de la même période.
4. **Secrets** : saisis dans un champ masqué, jamais réaffichés, jamais copiables ; après enregistrement seul « Enregistré · se termine par 1234 » (si `secretHint` existe, secrets de 12 caractères et plus) ou « Enregistré ».
5. **Données personnelles** : la console ne montre que des agrégats, des codes et des UID de métadonnées. Aucune soumission, aucun champ individuel, aucune charge utile complète dans les journaux d'écran (la charge se télécharge, elle ne s'affiche que par extrait de 50 lignes).
6. **Erreurs** : message FR/EN + action proposée ; le texte technique d'origine (anglais, DHIS2) est rangé dans un bloc repliable « Détail technique », jamais en premier niveau.
7. **Destructif ou engageant** = boîte de confirmation (`ConfirmDialog`) qui répète l'objet, la cible, la période et l'effet ; focus initial sur « Annuler ».
8. **Journalisation visible** : toute écriture confirme « Enregistré et journalisé » (le serveur appelle déjà `recordAudit`).

### 0.4 Accessibilité (R-NF-20, WCAG 2.2 AA)

- Assistant : liste ordonnée des étapes (`<ol>`), étape courante `aria-current="step"`, texte « Étape N sur 4 » lisible ; au changement d'étape, le focus va au titre de l'étape (`h2`, `tabIndex=-1`).
- Statuts : tag = icône + mot + jeton de couleur ; jamais la couleur seule. Les réussites et échecs de contrôle portent aussi un mot (« Conforme », « Bloquant », « Avertissement », « Non vérifié »).
- Résultats asynchrones (test de connexion, simulation, envoi) : annoncés dans une région `aria-live="polite"` **une fois au changement d'état**, pas à chaque rafraîchissement de 3 s.
- Formulaires : libellé visible, aide liée (`aria-describedby`), `aria-invalid`, résumé d'erreurs en tête avec liens vers les champs (mécanisme existant `features/admin/field-errors.tsx`).
- Tableaux : `caption`, `scope`, nom accessible complet sur chaque action de ligne (« Modifier la correspondance de IND_ENTREES »).
- Focus visible sur tous les contrôles ; ordre de tabulation = ordre visuel ; boîtes de dialogue à focus piégé, Échap, retour du focus.
- 360 px : pas de défilement horizontal ; tableaux → listes de cartes ; boutons d'action pleine largeur ; dialogues plein écran sous 720 px (règle `docs/design-system.md` §3.4).
- Thème clair et sombre : uniquement les jetons existants (`--ok-*`, `--warn-*`, `--danger-*`, `--brand*`, `--ink*`, `--surface*`, `--line*`). Aucun nouveau jeton n'est demandé à ce stade ; si `design-system` juge un composant « étapes » ou « chiffre de synthèse » nécessaire, il le crée dans `features/shell/ui/`.

### 0.5 Liste des cibles

```
┌──────────────────────────────────────────────────────────────────────────┐
│ Export sortant                                         [+ Nouvelle cible] │
│ Seules les données validées ou publiées sont transmises. Aucune donnée   │
│ individuelle ne part.                                                    │
├──────────────────────────────────────────────────────────────────────────┤
│ Labo DHIS2 (synthétique)                    ● Active   ◐ Envois réels    │
│ dhis2-labo.exemple.invalid · DHIS2 · hebdomadaire       désactivés       │
│ Correspondances : 12 indicateurs · 48 unités                             │
│ Dernier échange : Simulation · 2026W44 · ✓ Réussie · il y a 2 h          │
│                                                         [Ouvrir ▸]       │
├──────────────────────────────────────────────────────────────────────────┤
│ Export CSV partenaires                      ○ Désactivée                 │
│ Fichier plat · CSV                                      [Ouvrir ▸]       │
└──────────────────────────────────────────────────────────────────────────┘
```

- Le nombre d'unités mappées n'est pas dans `GET /export-targets` (seul `mappingCount` des indicateurs y est) : afficher « Unités : voir la fiche » tant que le compteur n'existe pas (**champ à ajouter, workflow-reports**, optionnel).
- « Dernier échange » : premier élément de `GET /export-jobs?targetId=` (un appel par cible) ; pour éviter N appels, **champ `lastJob` à ajouter à la liste (workflow-reports)**, optionnel.
- Vide (administrateur) : « Aucune cible d'export configurée. » + bouton « Configurer une première cible ». Vide (analyste) : « Aucune cible n'est disponible pour vos projets. Contactez un administrateur. »

---

## A. Assistant de connexion d'une cible (MDH-04)

**But** : brancher une cible DHIS2 (ou fichier plat) sans jamais exposer le secret, vérifier qu'elle répond, voir la version détectée, et laisser les envois réels fermés.

### A.1 Étapes

```mermaid
flowchart LR
  A1[1 Identification] --> A2[2 Adresse et période]
  A2 --> A3[3 Authentification]
  A3 --> A4[4 Vérification]
  A4 -->|Enregistrer en brouillon puis Tester| T{Test}
  T -->|Réussi| OK[Activer la cible]
  T -->|Échec| A3
  OK --> F[Fiche de la cible, onglet Correspondances]
```

| Étape | Champs | Contrôles côté écran | Contrôles serveur (existants) |
|---|---|---|---|
| 1 Identification | Nom (obligatoire) ; Type : DHIS2 / Fichier plat (CSV, Excel) ; Projet : « Tous les projets du pays » ou un projet | Nom non vide, 200 caractères max | 409 si nom déjà pris (contrainte unique) → message « Ce nom est déjà utilisé. » |
| 2 Adresse et période (DHIS2) | URL de l'instance ; Type de période (quotidien, hebdomadaire, mensuel, trimestriel, annuel) ; Ensemble de données (UID, facultatif). **Paramètres avancés** repliés : délai (5-300 s, défaut 60), stratégie d'import (défaut CREATE_AND_UPDATE), **suppression des valeurs retirées** | URL : `https://`, sans identifiant ni `?`/`#` ; UID : 11 caractères, une lettre puis lettres/chiffres | `422 invalid_config`, `422 outbound_refused` (adresse privée, http) |
| 2 bis (fichier plat) | Format CSV / Excel, séparateur, préfixe de fichier | — | `422 invalid_config` |
| 3 Authentification (DHIS2) | Mode : « Compte de service (utilisateur + mot de passe) » ou « Jeton d'accès personnel » ; Nom d'utilisateur (mode compte) ; Secret | Secret obligatoire à la création ; aucun préremplissage ; `autocomplete="new-password"` ; bouton « Afficher pendant la saisie » autorisé, état réinitialisé en quittant l'étape | — |
| 4 Vérification | Récapitulatif lecture seule (sans secret : « Secret saisi, il ne sera plus affiché ») ; bouton primaire « Enregistrer et tester » | — | `POST /export-targets` avec `enabled: false`, `liveEnabled: false` puis `POST /export-targets/:id/test` |

**Suppression des valeurs retirées (`retractRemoved`).** L'API la met à `true` par défaut ; elle peut supprimer des valeurs dans DHIS2 (`importStrategy=DELETE`). Tant que EXT-08 n'est pas tranchée, l'assistant **propose `false` par défaut**, montre le réglage dans le récapitulatif et l'explique (« Les valeurs déjà envoyées puis retirées de la plateforme ne seront pas supprimées dans DHIS2. »). Ce choix de valeur par défaut est une **proposition à valider par la DG**.

**Pourquoi « enregistrer en brouillon puis tester »** : la seule route de test existante teste une cible enregistrée (`POST /export-targets/:id/test`). La cible est créée désactivée et sans envoi réel, donc sans effet ; aucune route nouvelle n'est requise. Si le test échoue, la personne revient à l'étape 2 ou 3 : la suite se fait en `PATCH`. Fermer l'assistant après l'enregistrement laisse une cible « Désactivée » visible dans la liste (pas de cible fantôme).

### A.2 Écrans (largeur ≥ 1024 px)

```
┌─ Nouvelle cible d'export ─────────────────────────────────────────────────┐
│  ① Identification  ─  ② Adresse et période  ─  ❸ Authentification  ─  ④ │
│  Étape 3 sur 4                                                            │
│                                                                           │
│  Authentification                                                         │
│  Le secret est chiffré, puis n'est plus jamais affiché.                   │
│                                                                           │
│  Mode d'authentification                                                  │
│   (•) Compte de service — utilisateur et mot de passe                     │
│   ( ) Jeton d'accès personnel                                             │
│                                                                           │
│  Nom d'utilisateur                                                        │
│  [ compte-service-labo          ]                                         │
│                                                                           │
│  Mot de passe                                         [Afficher]          │
│  [ ••••••••••••                 ]                                         │
│  Utilisez un compte dédié à la plateforme, avec les seuls droits          │
│  d'import de valeurs agrégées.                                            │
│                                                                           │
│  [◂ Précédent]                                        [Suivant ▸]         │
└───────────────────────────────────────────────────────────────────────────┘
```

Étape 4, après « Enregistrer et tester » :

```
┌─ Nouvelle cible d'export ─────────────────────────────────────────────────┐
│  Étape 4 sur 4 — Vérification                                             │
│                                                                           │
│  Nom ............ Labo DHIS2 (synthétique)                                │
│  Instance ....... https://dhis2-labo.exemple.invalid                      │
│  Période ........ Hebdomadaire (ex. 2026W44)                              │
│  Authentification Compte de service · compte-service-labo                 │
│  Secret ......... Enregistré · se termine par 7Q2x                        │
│  Suppressions ... Désactivées (valeurs retirées conservées dans DHIS2)    │
│  Envois réels ... Fermés                                                  │
│                                                                           │
│  ┌ ✓ Connexion établie ───────────────────────────────────────────────┐  │
│  │ DHIS2 2.40.4 détectée · testé le 14/11/2026 à 10:32                 │  │
│  └─────────────────────────────────────────────────────────────────────┘  │
│                                                                           │
│  [Retester]   [Fermer, garder désactivée]          [Activer la cible ▸]   │
└───────────────────────────────────────────────────────────────────────────┘
```

Variante 360 px (étape 3) :

```
┌──────────────────────────────┐
│ Nouvelle cible               │
│ Étape 3 sur 4                │
│ Authentification             │
│ ▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓░░░░░         │
│                              │
│ Mode d'authentification      │
│ (•) Compte de service        │
│ ( ) Jeton d'accès personnel  │
│                              │
│ Nom d'utilisateur            │
│ [______________________]     │
│ Mot de passe                 │
│ [______________________]     │
│ [ Afficher pendant la saisie ]│
│                              │
│ [        Suivant         ]   │
│ [       Précédent        ]   │
└──────────────────────────────┘
```

(La barre de progression n'est qu'un renfort ; le texte « Étape 3 sur 4 » porte l'information. L'icône du bouton « Afficher » est toujours accompagnée du mot.)

### A.3 Résultat du test : lecture et messages

Aujourd'hui la route renvoie `{ ok, detail }` où `detail` est une chaîne anglaise (`"DHIS2 2.40.4"`, `"HTTP 401"`, `"Network error: TimeoutError"`, message de redirection ou d'adresse refusée). Lire la version dans une chaîne est fragile.

**Route à enrichir (workflow-reports)** : `POST /export-targets/:id/test` → `{ ok, detail, version: string | null, reason: "ok" | "unauthorized" | "forbidden" | "not_found" | "redirect" | "outbound_refused" | "timeout" | "network" | "http_error" | "invalid_answer", httpStatus: number | null, testedAt }`, et mémoriser le dernier résultat sur la cible (`lastTest: { ok, reason, version, testedAt, testedBy }`) pour l'afficher dans la fiche et dans la prévalidation. En attendant : afficher `ok` + « Détail technique » repliable contenant `detail` ; ne pas afficher de version.

| `reason` proposé | Message (FR) | Action proposée |
|---|---|---|
| ok | Connexion établie · DHIS2 {version} détectée | « Activer la cible » |
| ok, version absente | Connexion établie · version non communiquée par l'instance | idem |
| unauthorized / forbidden | Identifiants refusés par DHIS2. | « Remplacer le secret » (retour étape 3) |
| not_found | Aucune instance DHIS2 à cette adresse. Vérifiez l'URL (sans `/api` à la fin). | Retour étape 2 |
| redirect | L'instance a répondu par une redirection, refusée par sécurité. Utilisez l'adresse finale en https. | Retour étape 2 |
| outbound_refused | Adresse refusée par la politique de sortie (adresse privée ou non sécurisée). | Contacter l'exploitation (Saturin) |
| timeout / network | Instance injoignable dans le délai de {seconds} s. | « Retester » ; vérifier le réseau |
| http_error / invalid_answer | Réponse inattendue de l'instance (code {status}). | « Retester » ; « Détail technique » |

**Version détectée** : affichée telle que reçue, sans jugement de compatibilité tant que les versions cibles ne sont pas connues (EXT-01, EXT-05). Pas de libellé « compatible » inventé.

### A.4 Onglet Connexion (après création)

```
┌ Connexion ────────────────────────────────────────────────────────────────┐
│ Instance        https://dhis2-labo.exemple.invalid          [Modifier]    │
│ Période         Hebdomadaire                                              │
│ Authentification Compte de service · compte-service-labo                  │
│ Secret          Enregistré · se termine par 7Q2x  [Remplacer] [Retirer]   │
│ Dernier test    ✓ Réussi · DHIS2 2.40.4 · 14/11/2026 10:32  [Tester]     │
│ Déclencheur     Manuel                                       [Modifier]   │
│ États exportables Validé, Publié                                          │
│ ─────────────────────────────────────────────────────────────────────────│
│ Cible           ● Active                                  [Désactiver]    │
│ Envois réels    ◐ Fermés — seule la simulation est possible               │
│                                                [Ouvrir les envois réels]  │
└───────────────────────────────────────────────────────────────────────────┘
```

- Modification par sections (bouton « Modifier » → formulaire en place avec « Enregistrer » / « Annuler »), jamais d'enregistrement au changement d'un champ (corrige D4, D6).
- **Changement d'origine de l'URL** (schéma, hôte ou port) : le champ secret devient obligatoire dans le même formulaire, avec l'aide « Nouvelle adresse : saisissez à nouveau le secret. Il n'est jamais transmis à une autre instance. » (le serveur répond sinon `422 credentials_required`).
- Déclencheur « Planifié » : affiche les champs de planning (fréquence, heure UTC affichée avec l'heure de Madagascar en aide, jour, type de période exportée) dans le même formulaire ; jamais de PATCH partiel qui provoquerait `schedule_required`. « À la publication » : note « Aucun appel automatique n'est encore branché par le workflow » (constat `docs/api/integrations.md`).

### A.5 Actions destructives ou engageantes (confirmées)

| Action | Confirmation | Route |
|---|---|---|
| Retirer le secret | « Retirer le secret de {target} ? Les tests et les envois échoueront jusqu'à la saisie d'un nouveau secret. » | `PATCH { secret: null }` |
| Remplacer le secret | Saisie dans un dialogue ; confirmation implicite par « Enregistrer » ; toast « Secret remplacé et journalisé » | `PATCH { secret }` |
| Désactiver la cible | « Désactiver {target} ? Aucun envoi, planifié ou manuel, ne partira. L'historique est conservé. » | `PATCH { enabled: false }` |
| **Ouvrir les envois réels** | Confirmation renforcée : rappel « Décision réservée à la Direction ; aucun envoi vers une instance nationale en phase pré-ateliers » ; dernier test réussi exigé (sinon bouton grisé + raison) ; saisie du nom exact de la cible pour activer « Ouvrir les envois réels » | `PATCH { liveEnabled: true }` |
| Fermer les envois réels | Confirmation simple ; toujours disponible | `PATCH { liveEnabled: false }` |

Pas de suppression de cible : aucune route `DELETE` n'existe et l'historique doit rester ; « Désactiver » suffit.

### A.6 États

| État | Rendu |
|---|---|
| Chargement de la fiche | `LoadingState` (squelette) |
| Enregistrement en cours | Bouton primaire désactivé, libellé « Enregistrement… » ; champs non modifiables |
| Test en cours | Encadré « Test de connexion en cours… » (région live) ; bouton « Tester » désactivé ; durée max = délai configuré |
| Erreur de validation | Résumé en tête + message sous le champ (`useFieldErrors`) ; l'étape ne change pas |
| Erreur serveur ou réseau | `FormError` avec « Réessayer » ; les saisies, **sauf le secret**, sont conservées |
| Session expirée pendant l'assistant | Gestion existante (`authHandler`) ; au retour, l'assistant reprend à l'étape 1 sans secret |
| Succès | Toast « Cible enregistrée et journalisée » ; encadré de test ✓ ; focus sur l'encadré |
| Droits insuffisants | `ErrorState` « Droits insuffisants » ; pas de bouton « Nouvelle cible » |

---

## B. Correspondances (MDH-05)

**But** : relier explicitement chaque indicateur de la plateforme à un élément de données DHIS2 (et ses combinaisons) et chaque unité administrative à une unité d'organisation, saisir ou importer en CSV, voir les conflits avant d'enregistrer. **Aucune correspondance n'est proposée automatiquement.** Les UID réels viennent de l'OIM / du ministère (EXT-06) ; sur le labo, des UID synthétiques.

Visible pour l'administrateur seulement (API `connector:manage`). Deux sous-onglets : **Indicateurs** et **Unités géographiques**, chacun avec son propre « Enregistrer » (deux routes `PUT` distinctes qui remplacent l'ensemble).

### B.1 Étapes

```mermaid
flowchart TD
  L[Liste : indicateurs connus + correspondances] --> E{Saisir}
  E -->|Une ligne| D[Panneau d'édition de la ligne]
  E -->|En masse| I[Importer un CSV]
  I --> P[Aperçu de l'import : ajouts, modifications, retraits, erreurs]
  P -->|Erreurs| I
  P -->|Appliquer à la liste| L
  D --> L
  L --> C{Conflits bloquants ?}
  C -->|Oui| R[Résumé des conflits, Enregistrer désactivé]
  R --> L
  C -->|Non| S[Enregistrer : confirmation du remplacement]
  S --> OK[Enregistré et journalisé]
```

### B.2 Sous-onglet Indicateurs

Sources : correspondances `GET /export-targets/:id/mappings` (existante) ; liste des indicateurs actifs `GET /api/analytics/indicators` (existante — `frontend` vérifie le contrat et le droit requis dans `docs/api/analytics.md`). La liste montre **tous les indicateurs**, mappés ou non, pour rendre visibles les manques.

```
┌ Correspondances ▸ [Indicateurs] [Unités géographiques] ─────────────────────┐
│ 12 sur 15 indicateurs mappés · 1 conflit bloquant · 1 format invalide       │
│ [Rechercher un indicateur ____]  Afficher : [Tous ▾]                         │
│                                   [Importer un CSV] [Exporter en CSV]        │
│ ⚠ 2 problèmes empêchent l'enregistrement : Voir IND_SORTIES · IND_TRANSIT    │
│┌──────────────┬──────────────┬─────────────┬──────────┬───────────┬────────┐│
││ Indicateur   │ Élément DHIS2│ Combinaison │ Transf.  │ État      │        ││
│├──────────────┼──────────────┼─────────────┼──────────┼───────────┼────────┤│
││ IND_ENTREES  │ aBcDeFgHiJ1  │ (défaut)    │ ×1       │ ✓ Complet │[Modif.]││
││ Entrées      │              │             │          │           │        ││
││ IND_SORTIES  │ aBcDeFgHiJ2  │ kLmNoPqRsT3 │ ×1       │ ✖ Conflit │[Modif.]││
││ IND_TRANSIT  │ aBcDeFgHiJ2  │ kLmNoPqRsT3 │ ×1       │ ✖ Conflit │[Modif.]││
││ IND_RETOURS  │ 12ab         │ —           │ ×1       │ ✖ Format  │[Modif.]││
││ IND_FEMMES   │ —            │ —           │ —        │ ○ Non     │[Mapper]││
││              │              │             │          │   mappé   │        ││
│└──────────────┴──────────────┴─────────────┴──────────┴───────────┴────────┘│
│ Les modifications ne sont pas enregistrées.        [Annuler] [Enregistrer]   │
└──────────────────────────────────────────────────────────────────────────────┘
```

Panneau d'édition d'une ligne (dialogue ; plein écran sous 720 px) :

| Champ | Règle | Aide |
|---|---|---|
| Indicateur | Lecture seule (choisi dans la liste) | Code + libellé |
| Élément de données DHIS2 (UID) | Obligatoire pour DHIS2 ; format : 11 caractères, une lettre puis lettres ou chiffres | « Copiez l'UID depuis DHIS2 (Maintenance ▸ Élément de données). Aucune valeur n'est proposée automatiquement. » |
| Combinaison d'options de catégorie (UID) | Facultatif ; même format | « Vide = combinaison par défaut de DHIS2. » |
| Combinaison d'options d'attribut (UID) | Facultatif ; même format | — |
| Transformation | Multiplicateur (défaut 1), décimales (0-10, vide = inchangé), « Arrondir à l'entier » | Exemple calculé : « 1 234,56 → 1 235 » |
| Active | Case | « Une correspondance inactive n'est pas envoyée et ne déclenche aucune suppression. » |

Fichier plat : l'élément est un nom de colonne, pas d'UID ; contrôle de format désactivé, libellé « Nom de colonne ».

États d'une ligne (texte + icône ; jetons `--ok-*`, `--danger-*`, `--warn-*`, neutre) :

| État | Règle | Bloquant ? |
|---|---|---|
| ✓ Complet | Élément renseigné, format valide, pas de collision | — |
| ○ Non mappé | Indicateur sans ligne | Non (ses valeurs seront exclues, motif « sans correspondance ») |
| ⏸ Inactif | Ligne présente, case Active décochée | Non |
| ✖ Format | UID mal formé (DHIS2) | **Oui** |
| ✖ Conflit | Deux lignes actives avec même élément et mêmes combinaisons (même règle que le serveur, `422 duplicate_mapping`) | **Oui** |
| ✖ Incomplet | Ligne créée sans élément | **Oui** |

L'**existence** des UID dans DHIS2 n'est pas vérifiée ici (pas de route) : c'est la prévalidation en ligne (C, route à créer). La colonne ne dit donc jamais « valide », seulement « Complet ».

### B.3 Sous-onglet Unités géographiques

Sources : `GET/PUT /export-targets/:id/unit-mappings` (existantes) ; référentiel `GET /api/ingestion/units` (existante — vérifier que l'identifiant DHIS2 du référentiel, `dhis2_org_unit_id`, y est exposé).

```
┌ Correspondances ▸ [Indicateurs] [Unités géographiques] ─────────────────────┐
│ 46 sur 48 unités avec une unité d'organisation · 0 conflit                   │
│ Niveau : [District ▾]  [Rechercher ____]  [Importer un CSV] [Exporter CSV]   │
│┌──────────────────────┬──────────────┬──────────────────────────┬─────────┐ │
││ Unité (code)         │ Unité d'org. │ Origine                  │         │ │
│├──────────────────────┼──────────────┼──────────────────────────┼─────────┤ │
││ District A (MG-D-01) │ uVwXyZaBc11  │ Correspondance de la cible│[Modif.] │ │
││ District B (MG-D-02) │ uVwXyZaBc12  │ Référentiel géographique │[Remplacer]│
││ District C (MG-D-03) │ —            │ ○ Aucune                 │[Mapper] │ │
│└──────────────────────┴──────────────┴──────────────────────────┴─────────┘ │
│ Pagination : 1-50 sur 48                                                     │
└──────────────────────────────────────────────────────────────────────────────┘
```

- Colonne « Origine » : la correspondance propre à la cible prévaut sur l'identifiant du référentiel (règle serveur). On montre les deux pour qu'aucune valeur « héritée » ne paraisse devinée.
- Conflit bloquant : deux unités vers la même unité d'organisation dans la correspondance de la cible (`422 duplicate_mapping`). Conflit non bloquant à l'enregistrement mais signalé : deux unités héritant du même identifiant du référentiel (le serveur exclura les deux, motif `target_conflict`) → avertissement « Ces deux unités seront exclues de l'envoi ».
- Jusqu'à 20 000 lignes (`putUnitMappingsSchema`) : recherche, filtre par niveau, pagination ; aucune liste déroulante géante.

### B.4 Import et export CSV

Pas de route d'import : l'écran lit le fichier dans le navigateur, montre un aperçu, puis envoie le résultat par le `PUT` existant (le serveur revalide tout). **Route facultative à créer (workflow-reports)** : `POST /export-targets/:id/mappings/validate` (contrôle serveur sans enregistrement) si `frontend` juge la double règle de validation risquée.

Format proposé (UTF-8, en-tête obligatoire, séparateur `,` ou `;` détecté sur la ligne d'en-tête) :

| Fichier | Colonnes |
|---|---|
| Indicateurs | `indicator_code, data_element, category_option_combo, attribute_option_combo, scale, decimals, integer, enabled` |
| Unités | `unit_code, org_unit` |

Écran d'aperçu (étape obligatoire, rien n'est appliqué avant) :

```
┌ Importer des correspondances d'indicateurs ─────────────────────────────────┐
│ Fichier : correspondances-labo.csv · 16 lignes lues                         │
│                                                                              │
│  + 3 ajouts    ~ 2 modifications    = 9 inchangées    − 1 retrait            │
│  ✖ 1 ligne en erreur (l'import est impossible tant qu'elle reste)           │
│                                                                              │
│ Erreurs                                                                      │
│  Ligne 7 · IND_XYZ : indicateur inconnu de la plateforme                     │
│                                                                              │
│ Retraits (présents aujourd'hui, absents du fichier)                          │
│  IND_TRANSIT → aBcDeFgHiJ2                                                   │
│                                                                              │
│ [Annuler]                        [Appliquer à la liste (non enregistré)]     │
└──────────────────────────────────────────────────────────────────────────────┘
```

- Le fichier **remplace** l'ensemble (sémantique du `PUT`) ; les retraits sont donc listés explicitement.
- Erreurs bloquantes : en-tête manquant, colonne inconnue, indicateur ou unité inconnu, UID mal formé, doublon dans le fichier, valeur numérique invalide, fichier > 2 000 lignes (indicateurs) / 20 000 (unités), fichier non UTF-8.
- « Appliquer à la liste » ne fait que charger la liste ; l'enregistrement reste l'étape B.5.
- Export CSV : produit à partir de la liste affichée ; cellules commençant par `=`, `+`, `-`, `@` neutralisées (même règle que le connecteur fichier plat) ; nom `correspondances-indicateurs-<nom-cible>-<AAAA-MM-JJ>.csv`.
- Excel : non proposé en P0 (le BOARD mentionne CSV/Excel) — **à arbitrer** par le chef de projet ; le CSV s'ouvre dans Excel.

### B.5 Enregistrement (action engageante)

« Enregistrer » est désactivé tant qu'il existe un bloquant ou qu'aucune modification n'a été faite ; la raison est affichée et liée au bouton (`aria-describedby`). Confirmation :

> **Remplacer les correspondances d'indicateurs de {target} ?** {added} ajouts, {changed} modifications, {removed} retraits. Retirer une correspondance ne supprime aucune valeur déjà présente dans DHIS2. L'ancienne et la nouvelle configuration sont journalisées.

Quitter l'onglet avec des modifications non enregistrées : dialogue « Quitter sans enregistrer ? ».

### B.6 États

| État | Rendu |
|---|---|
| Chargement | Squelette de tableau (5 lignes) |
| Vide (aucun indicateur actif sur le projet) | « Aucun indicateur actif. Les indicateurs se configurent dans Analyse. » |
| Vide (aucune correspondance) | Tous les indicateurs « Non mappé » + encadré « Commencez par saisir une ligne ou importer un CSV. » |
| Recherche sans résultat | « Aucun indicateur ne correspond à « {query} ». » + « Effacer la recherche » |
| Erreur de lecture | `ErrorState` + « Réessayer » |
| `422 duplicate_mapping` du serveur | Lignes concernées marquées « Conflit » (si `details` les donne), sinon résumé « Le serveur a refusé : deux correspondances visent la même cible. » ; la saisie est conservée |
| Succès | Toast « Correspondances enregistrées et journalisées » ; compteur mis à jour |

---

## C. Prévalidation et simulation (MDH-06)

**But** : avant tout envoi, savoir ce qui partirait, ce qui serait exclu et pourquoi, ce qui serait retiré de DHIS2, et télécharger la charge exacte. La simulation est **toujours** possible (elle n'appelle pas DHIS2) ; l'envoi réel n'est proposé qu'à la fin, s'il est ouvert et sans bloquant.

### C.1 Étapes

```mermaid
flowchart LR
  P[1 Périmètre] --> K[2 Contrôles]
  K --> S[3 Simulation]
  S --> R[4 Résultat lisible + téléchargements]
  R -->|Envois réels ouverts, aucun bloquant| E[5 Envoi réel confirmé]
  R -->|Sinon| X[Corriger : lien vers Correspondances ou Connexion]
```

### C.2 Étape 1 — Périmètre

| Champ | Règle |
|---|---|
| Projet | Projet de la barre de contexte (existant) ; si aucun : « Choisissez un projet dans la barre de contexte. » |
| Période | Sélecteur **selon le type de période de la cible** (semaine ISO, mois, trimestre, année, jour). L'écran calcule début/fin et affiche le code DHIS2 produit : « Semaine 44 · 26 oct. – 1 nov. 2026 · période DHIS2 2026W44 ». Plus de libellé libre (corrige D9). La plage libre reste disponible en « Paramètres avancés », avec l'avertissement « plusieurs périodes DHIS2 seront produites ». |
| Unités | « Toutes les unités » (défaut) ou une sélection (`unitCodes`). Aide : « Avec une sélection, les valeurs retirées ne sont pas calculées. » |
| États | Les états exportables de la cible, cochés ; on peut en retirer, pas en ajouter (`422 state_not_exportable` sinon). |

### C.3 Étape 2 — Contrôles (prévalidation)

```
┌ Prévalidation · Labo DHIS2 · 2026W44 ───────────────────────────────────────┐
│ ✓ Conforme      Cible active                                                 │
│ ✓ Conforme      Dernier test de connexion réussi (14/11/2026)                │
│ ✓ Conforme      12 correspondances d'indicateurs actives, sans conflit      │
│ ⚠ Avertissement 2 unités sans unité d'organisation : leurs valeurs seront   │
│                 exclues                                [Voir les unités]     │
│ ⚠ Avertissement 3 indicateurs non mappés                [Voir]               │
│ ? Non vérifié   Existence des UID dans DHIS2 (contrôle en ligne non         │
│                 disponible)                                                  │
│ ✖ Bloquant      Envois réels fermés sur cette cible — simulation seulement  │
│                                                                              │
│ La simulation est possible malgré les bloquants : elle n'envoie rien.       │
│                                             [Lancer la simulation ▸]         │
└──────────────────────────────────────────────────────────────────────────────┘
```

Origine des contrôles :

| Contrôle | Source | Disponible aujourd'hui ? |
|---|---|---|
| Cible active, envois réels ouverts, type de période | `GET /export-targets` | Oui |
| Dernier test de connexion | `lastTest` | **Non : champ à créer (workflow-reports, cf. A.3)** ; sinon « ? Non vérifié » |
| Correspondances complètes, sans conflit, format UID | `GET …/mappings`, `GET …/unit-mappings` | Oui pour l'**administrateur** ; pour l'analyste (pas de droit de lecture) : **route à créer** |
| Existence des UID, appartenance de l'élément à l'ensemble de données, orgUnit dans la hiérarchie et assignée à l'ensemble, période ouverte | DHIS2 (métadonnées) | **Route à créer (workflow-reports, MDH-06)** : `POST /export-targets/:id/preflight` `{ projectId, period, unitCodes?, online: boolean }` → `{ checks: [{ key, level: ok\|warning\|blocking\|unchecked, count, items?: [{ code, target }] }], checkedAt }`, lisible avec `export:run`. Sans elle, ces lignes restent « ? Non vérifié » et l'écran le dit. |

Règle : « Bloquant » empêche l'envoi réel, **jamais la simulation**. « Non vérifié » n'est jamais présenté comme conforme.

### C.4 Étape 3 — Simulation

`POST /export-jobs` `{ mode: "dry_run", targetId, projectId, period, unitCodes?, states? }` (existante). Réponses : `202` → suivi du travail ; `200` avec `duplicateOf` → « Une simulation identique est déjà en cours » + lien vers elle (corrige D16) ; `422 state_not_exportable`, `409 target_disabled`, `501 provider_unavailable` → message dédié (`microcopie.md`).

Chargement : encadré « Simulation en cours… » avec l'état réel (`queued` « En file d'attente », `running` « Calcul des valeurs »), rafraîchi toutes les 3 s (comportement actuel), annoncé une seule fois par changement.

### C.5 Étape 4 — Résultat lisible

Sources : `GET /export-jobs/:id` (`rowCount`, `excludedCount`, `summary.points`, `summary.excluded` par motif, `summary.toRetract`, `payloadSha256`) et `GET /export-jobs/:id/payload` (extrait). Toutes existantes.

```
┌ Résultat de la simulation · 2026W44 · 14/11/2026 10:41 ─────────────────────┐
│ ✓ Simulation terminée. Rien n'a été envoyé.                                  │
│                                                                              │
│  ┌──────────┐  ┌──────────┐  ┌──────────────────────┐                        │
│  │   184    │  │    9     │  │          0           │                        │
│  │ valeurs  │  │ valeurs  │  │ valeurs à retirer     │                        │
│  │ prêtes   │  │ exclues  │  │ de DHIS2              │                        │
│  └──────────┘  └──────────┘  └──────────────────────┘                        │
│                                                                              │
│ Exclusions par motif                                                         │
│  Sans correspondance d'indicateur ......... 4  [Corriger ▸]                  │
│  Unité sans unité d'organisation .......... 2  [Corriger ▸]                  │
│  Petites cellules masquées (protection) ... 3  (normal, aucune action)       │
│                                                                              │
│ Aperçu (50 premières valeurs sur 184)                    [Voir plus ▾]       │
│ ┌ Élément ────┬ Unité d'org. ┬ Période ┬ Combinaison ┬ Valeur ┐            │
│ │ aBcDeFgHiJ1 │ uVwXyZaBc11  │ 2026W44 │ (défaut)    │    312 │            │
│ └─────────────┴──────────────┴─────────┴─────────────┴────────┘            │
│                                                                              │
│ Empreinte de la charge (SHA-256) : 3f9a…c21e  [Copier l'empreinte]           │
│ [Télécharger le JSON]  [Télécharger en CSV]                                  │
│                                                                              │
│ Envoi réel : indisponible — les envois réels sont fermés sur cette cible.   │
└──────────────────────────────────────────────────────────────────────────────┘
```

- Motifs (`ExcludeReason`, `points.ts`) tous traduits ; `suppressed` est présenté comme une **protection normale** (petites cellules), pas comme une erreur.
- « Corriger ▸ » mène à l'onglet Correspondances filtré (administrateur) ; pour l'analyste : « Signalez-le à un administrateur ».
- Le détail « quels indicateurs, quelles unités » n'existe pas : `summary.excluded` ne donne que des comptes par motif. **Champ à créer (workflow-reports)** : `summary.excludedItems: [{ indicatorCode, unitCode, reason }]` (codes de configuration seulement, plafonné, ex. 500). Sans lui, l'écran affiche les comptes uniquement.
- Aperçu : UID seulement (la charge n'en contient pas d'autre). Correspondance UID → libellé pour l'administrateur à partir des correspondances chargées ; libellés côté serveur **facultatifs (à créer)**.
- Téléchargement JSON : route existante (`?download=1`, journalisée). CSV : conversion dans le navigateur à partir de `GET …/payload` (mêmes colonnes que l'aperçu, cellules neutralisées) — **à valider par frontend** ; sinon route à créer.
- `toRetract > 0` : encadré d'avertissement « {count} valeurs déjà présentes dans DHIS2 seraient supprimées lors d'un envoi complet. » — visible même si les envois réels sont fermés.
- **Simulation DHIS2 (labo)** : appel réel de l'instance avec `dryRun=true` pour obtenir le résumé d'import que DHIS2 produirait. N'existe pas (le mode `dry_run` actuel n'appelle pas DHIS2). **Route à créer (workflow-reports), P1, après MDH-03** ; l'écran la présentera comme un second bouton distinct, « Simuler dans DHIS2 (labo) », jamais confondu avec la simulation locale.

### C.6 Étape 5 — Envoi réel (confirmé)

Bouton « Envoyer vers DHIS2 » visible si l'utilisateur a `export:run` ; actif seulement si : cible active, envois réels ouverts, aucun contrôle bloquant, simulation de la même période terminée. Sinon grisé + raison liée.

> **Envoyer vers {target} ?**
> Instance : {host} · Période : {period} ({dhisPeriod}) · {rows} valeurs prêtes selon la simulation de {time}.
> {retract} valeurs seraient supprimées de DHIS2. *(ligne présente seulement si > 0)*
> Les valeurs sont recalculées au moment de l'envoi : si des lots ont changé depuis la simulation, le nombre peut différer. L'envoi est journalisé.
> [Annuler] [Envoyer]

Phase pré-ateliers : `liveEnabled` reste faux ; l'étape 5 n'est démontrable que sur le labo, sur décision DG.

### C.7 États

| État | Rendu |
|---|---|
| Aucun projet sélectionné | Message + lien vers la barre de contexte ; étapes inactives |
| Aucun lot exportable sur la période | Résultat « 0 valeur prête » + « Aucun lot validé ou publié sur cette période. » (pas une erreur) |
| Fournisseur de données non enregistré (`501 provider_unavailable`) | « Le calcul des valeurs n'est pas disponible sur cette instance. Contactez l'exploitation. » |
| Simulation `failed` | Encadré d'erreur + « Détail technique » (`error`) + « Relancer la simulation » |
| Charge pas encore prête (`409 not_ready`) | Boutons de téléchargement désactivés avec « Disponible à la fin de la simulation » |
| Succès | Résultat C.5, focus sur son titre |

---

## D. Supervision des échanges (MDH-08)

**But** : voir ce qui est parti, ce qui a échoué et pourquoi, sans aucune donnée personnelle, et relancer de façon sûre.

### D.1 Liste

Source : `GET /export-jobs?targetId=&projectId=&limit=&offset=` (existante ; 50 par défaut, 200 max). Filtres serveur absents : filtrage **dans la page chargée** + « Charger les suivants » (offset). **Paramètres à ajouter (workflow-reports)** : `status`, `mode`, `from`, `to`, `periodStart` — nécessaires dès que l'historique dépasse 200 échanges.

```
┌ Échanges · Labo DHIS2 ──────────────────────────────────────────────────────┐
│ À traiter : ✖ 1 échec · ◐ 1 partiel · ↻ 1 nouvelle tentative prévue         │
│ Résultat [Tous ▾]  Mode [Tous ▾]  Lancé entre [__/__/____] et [__/__/____]  │
│                                                      [Effacer les filtres]   │
│┌────────────────┬───────────────┬────────────┬──────────────┬──────┬───────┐│
││ Lancé le       │ Période       │ Mode       │ Résultat     │Val.  │       ││
│├────────────────┼───────────────┼────────────┼──────────────┼──────┼───────┤│
││ 14/11 10:41    │ S44 · 2026W44 │ Simulation │ ✓ Simulation │ 184  │[Détail]│
││ 13/11 08:00    │ S44 · 2026W44 │ Envoi réel │ ✖ Échec      │  —   │[Détail]│
││ 12/11 08:00    │ S43 · 2026W43 │ Envoi réel │ ◐ Partiel    │ 170  │[Détail]│
││ 11/11 08:00    │ S43 · 2026W43 │ Envoi réel │ ↻ Nouvelle   │  —   │[Détail]│
││                │               │ (planifié) │   tentative  │      │       ││
││                │               │            │   15:30 (2/5)│      │       ││
│└────────────────┴───────────────┴────────────┴──────────────┴──────┴───────┘│
│ 4 échanges affichés                                [Charger les suivants]    │
└──────────────────────────────────────────────────────────────────────────────┘
```

- La période se lit dans `scope.period.label` (et non `periodLabel`, cf. D1 de `etat-actuel.md`) ; le code DHIS2 se déduit du type de période de la cible.
- Pas de bouton « Réessayer » dans la liste : la reprise se fait depuis le détail, après lecture du motif (corrige D5, D15).
- 360 px : chaque échange devient une carte (période, résultat, mode, date, « Voir le détail »).

```
┌──────────────────────────────┐
│ S44 · 2026W44                │
│ ✖ Échec · Envoi réel         │
│ Lancé le 13/11/2026 08:00    │
│ [     Voir le détail      ]  │
└──────────────────────────────┘
```

### D.2 Détail d'un échange

Source : `GET /export-jobs/:id` (existante). Panneau latéral ≥ 1280 px, page sinon.

```
┌ Échange du 13/11/2026 08:00 · Envoi réel · Planifié ────────────────────────┐
│ ✖ Échec — DHIS2 a refusé la requête.                                         │
│ Rien n'a été enregistré dans DHIS2. Les valeurs repartiront au prochain      │
│ envoi.                                                                       │
│                                                                              │
│ Chronologie                                                                  │
│  Créé 08:00:00 · Démarré 08:00:02 · Terminé 08:00:05 · Tentative 1 sur 5    │
│                                                                              │
│ Périmètre                                                                    │
│  Période S44 (2026W44) · Toutes les unités · États : Validé, Publié          │
│                                                                              │
│ Réponse de DHIS2                                                             │
│  Code HTTP 409 · Statut ERROR                                                │
│  Attendu 184 · Importées 0 · Mises à jour 0 · Ignorées 0 · Supprimées 0     │
│  Conflits (2)                                                                │
│   aBcDeFgHiJ2 · message d'origine DHIS2 (non traduit) : « … »               │
│                                                                              │
│ Exclusions avant envoi : 9 (4 sans correspondance, 2 unités, 3 protection)  │
│                                                                              │
│ ▸ Détail technique                                                           │
│ Empreinte 3f9a…c21e [Copier]                                                 │
│                                                                              │
│ [Télécharger la charge (JSON)]                     [Relancer cet envoi…]     │
└──────────────────────────────────────────────────────────────────────────────┘
```

Contenu autorisé : codes d'indicateurs et d'unités, UID de métadonnées, comptes, codes HTTP, messages DHIS2 (portant sur des métadonnées), empreinte. **Interdit** : secret, en-tête d'authentification, URL avec identifiants, toute soumission ou champ individuel. Le demandeur (`requestedBy`) est un identifiant ; l'afficher en nom demande **un champ à ajouter (workflow-reports)**, sinon « Lancé par : planification » / « Lancé manuellement ».

Phrase d'explication par statut (première ligne du détail ; textes dans `microcopie.md`) :

| Statut | Explication | Action proposée |
|---|---|---|
| `queued` | En file d'attente : le traitement démarre dans quelques secondes. | — |
| `running` | Envoi en cours. | — |
| `succeeded` | DHIS2 a confirmé toutes les valeurs envoyées. | — |
| `dry_run` | Simulation : rien n'a été envoyé. | Télécharger la charge |
| `partial` | DHIS2 n'a pas confirmé toutes les valeurs (conflits ou comptes incomplets). Rien n'est noté comme envoyé : tout repartira. | Lire les conflits, corriger, relancer |
| `failed` | L'envoi a échoué ; rien n'a été enregistré. | Lire le motif, corriger, relancer |
| `retry_wait` | Erreur temporaire ; nouvelle tentative automatique le {date} (tentative {n} sur {max}). | Attendre (pas de relance manuelle : la route la refuse) |
| `refused` | Envoi refusé avant tout appel : {motif : cible désactivée, envois réels fermés, état non exportable}. | Corriger la configuration |

« Partiel » et « Échec » : la lecture stricte (`DH-01`) est expliquée ; aucune formulation ne laisse croire à un succès.

Les messages `error` du serveur sont en anglais libre ; **champ à ajouter (workflow-reports)** : `errorCode` stable (`dhis2_rejected`, `unauthorized`, `network`, `timeout`, `counts_mismatch`, `conflicts`, `file_too_large`, `live_disabled`, `target_disabled`, `state_not_exportable`…) pour traduire. En attendant, phrase générique par statut + `error` dans « Détail technique ».

### D.3 Reprise sécurisée

Route existante : `POST /export-jobs/:id/retry`, pour `failed`, `partial`, `refused` seulement ; crée un **nouvel** échange du **même mode**, `force: true` (tout est renvoyé), lié par `retryOf`. Une réémission complète (sans sélection d'unités) d'une cible dont `retractRemoved` est vrai peut aussi **supprimer** des valeurs dans DHIS2.

Confirmation (toujours, même pour une simulation) :

> **Relancer l'envoi de la période {period} vers {target} ?**
> Mode : {mode}. Toutes les valeurs de la période seront renvoyées ; DHIS2 met à jour les valeurs existantes sans créer de doublon.
> *(si mode réel et suppressions actives)* Les valeurs retirées de la plateforme depuis le dernier envoi seront **supprimées de DHIS2**.
> *(si mode réel)* Conseil : relancez d'abord une simulation de la même période. [Simuler d'abord]
> [Annuler] [Relancer]

- Envoi réel et cible dont les envois réels ont été refermés : bouton grisé + « Les envois réels sont fermés sur cette cible. »
- **Option à créer (workflow-reports)** : `POST /export-jobs/:id/retry { retract: false }` pour relancer sans suppression distante, tant que EXT-08 n'est pas tranchée.
- Après relance : le nouvel échange s'ouvre (focus sur son titre), le détail de l'original affiche « Relancé le … → voir l'échange ».

### D.4 États

| État | Rendu |
|---|---|
| Chargement | Squelette de tableau |
| Vide | « Aucun échange pour cette cible. Lancez une simulation depuis l'onglet Prévalidation. » + lien |
| Filtres sans résultat | « Aucun échange ne correspond aux filtres. » + « Effacer les filtres » |
| Erreur | `ErrorState` + « Réessayer » |
| Relance refusée (`409 not_retryable`) | « Cet échange ne peut plus être relancé (statut {status}). » ; la liste se rafraîchit |
| Relance réussie | Toast « Nouvel envoi créé et journalisé » |
| Échange introuvable ou d'un autre projet (404/403) | « Échange introuvable ou non autorisé. » + retour à la liste |

---

## 6. Synthèse des routes

| Besoin | Route | Statut |
|---|---|---|
| Lister, créer, lire, modifier une cible | `GET/POST /export-targets`, `GET/PATCH /export-targets/:id` | Existante |
| Tester une cible enregistrée | `POST /export-targets/:id/test` | Existante (`{ ok, detail }`) |
| Résultat de test structuré (version, motif) et dernier test mémorisé | `POST /export-targets/:id/test` enrichi, `lastTest` sur la cible | **Route à créer (workflow-reports)** |
| Correspondances indicateurs et unités | `GET/PUT …/mappings`, `GET/PUT …/unit-mappings` | Existante |
| Validation serveur d'un import sans enregistrer | `POST …/mappings/validate` | **Route à créer (workflow-reports)**, facultative |
| Lecture des contrôles de correspondance par un analyste | dans `POST …/preflight` | **Route à créer (workflow-reports)** |
| Prévalidation des métadonnées DHIS2 | `POST /export-targets/:id/preflight` | **Route à créer (workflow-reports), MDH-06** |
| Simulation locale, envoi réel | `POST /export-jobs` | Existante |
| Simulation dans DHIS2 (`dryRun=true`, labo) | à définir | **Route à créer (workflow-reports), P1, après MDH-03** |
| Détail des exclusions par indicateur/unité | `summary.excludedItems` | **Champ à créer (workflow-reports)** |
| Liste, détail, charge, fichier | `GET /export-jobs`, `GET /export-jobs/:id`, `…/payload`, `…/artifact` | Existante |
| Filtres serveur du journal | `status`, `mode`, `from`, `to` sur `GET /export-jobs` | **Paramètres à créer (workflow-reports)** |
| Code d'erreur traduisible | `errorCode` sur l'échange | **Champ à créer (workflow-reports)** |
| Reprise | `POST /export-jobs/:id/retry` | Existante |
| Reprise sans suppression distante | `retry { retract: false }` | **Option à créer (workflow-reports)**, dépend de EXT-08 |
| Nom du demandeur, dernier échange et nombre d'unités dans la liste | champs de vue | **Champs à créer (workflow-reports)**, facultatifs |

## 7. Validations demandées avant implémentation

| Qui | Quoi |
|---|---|
| `design-system` | Composants : étapes d'assistant (liste ordonnée + `aria-current`), chiffre de synthèse, bloc repliable « Détail technique », liste de cartes pour tableaux sous 720 px ; usage des jetons d'état ; contrastes clair/sombre des tags « Non vérifié » et « Inactif » |
| `frontend` | Faisabilité : URL par onglet, lecture CSV dans le navigateur, conversion JSON → CSV, garde de sortie avec modifications, rafraîchissement sans annonces répétées ; correction du contrat D1 en premier |
| `workflow-reports` | Routes et champs marqués « à créer » ; confirmation de la règle de format d'UID à partager (`packages/shared`, via `data-core`) |
| DG | Valeur par défaut de `retractRemoved` dans l'assistant ; qui peut envoyer en réel et relancer (EXT-09) ; ouverture des envois réels sur le labo |
