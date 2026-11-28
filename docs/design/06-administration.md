# 06 - Administration (`s-adm`)

Ticket UX-07. Source : `docx/mdp-v2.html`, section `#s-adm`, JS `GEO`, `#al`, `#users`, `#audit`. Exigences : §3 (R-AC-1 à R-AC-5), §4 (R-KB-1 à R-KB-8), §5.3 (R-GEO-1 à R-GEO-4), §9 (R-AL-1 à R-AL-8), §11 (R-IO-1 à R-IO-5, R-DH-1 à R-DH-4), R-NF-10, R-NF-14, R-NF-16, R-VW-1, R-RP-1, R-RP-6. Design system : `00-design-system.md`.
Implémentation : `frontend-workflow-admin`. Back-end : `backend-core` (utilisateurs, rôles, audit), `backend-ingestion` (KoBo, géographie), `backend-analytics` (seuils), `backend-integrations` (export, modèles, IA).

---

## 1. Objectif et rôles

**Objectif.** Console unique pour configurer et surveiller la plateforme : connecteur KoBo (formulaires, santé de l'ingestion), export sortant (DHIS2, fichiers plats), correspondance géographique, seuils d'alerte, utilisateurs et rôles, journal d'audit. Toute modification est journalisée avec acteur, horodatage, ancienne et nouvelle valeur (R-AC-3, R-AL-6).

| Rôle | Accès |
|---|---|
| Administrator | Accès complet |
| Project Manager | Ses projets seulement : seuils, correspondance de formulaires et de géographie du projet, utilisateurs du projet (SRS §3 : « Creates projects, maps KoBo forms to projects, assigns users, sets alert thresholds ») |
| Country Analyst, HQ Reviewer | Aucun accès à l'écran (lecture du journal d'audit limitée à leurs objets dans leurs écrans) |

L'accès est contrôlé côté serveur (R-NF-11) ; l'entrée « Administration » n'apparaît dans la navigation que pour les rôles autorisés.

## 2. Arbre des composants

La maquette empile huit cartes sur une page. Avec le périmètre complet du SRS, la page devient une **console à sections** (navigation latérale interne ou onglets) :

```
AdminPage
├─ DataStateBanner / bandeau de mode administration (« Toute modification est journalisée »)
├─ AdminNav (onglets à gauche ≥ 1024 px, liste déroulante sinon)
│  ├─ Connecteur KoBo
│  ├─ Projets et formulaires
│  ├─ Référentiel géographique
│  ├─ Seuils d'alerte
│  ├─ Export sortant
│  ├─ Rapports et IA
│  ├─ Utilisateurs et rôles
│  ├─ Paramètres (avertissement provisoire, rétention, session)
│  └─ Journal d'audit
└─ Section courante
   ├─ KoboConnectorCard : statut, serveur, authentification (jeton jamais affiché), REST Service, rattrapage, dernière soumission, journal d'ingestion
   ├─ FormMappingTable : formulaires découverts (assets) → projet, versions, état
   ├─ GeoReferenceTable + QuarantineTable
   ├─ ThresholdTable + ThresholdDialog
   ├─ ExportTargetCard (DHIS2) + ExportMappingTable + ExportJobList
   ├─ TemplateList + AiProviderCard
   ├─ UserTable + InviteDialog + RoleGrantMatrix
   ├─ SettingsForm
   └─ AuditLogTable (filtres, export)
```

## 3. Données affichées (champ → source API)

| Section | Champs | Source proposée |
|---|---|---|
| Connecteur KoBo | `baseUrl`, `authStatus`, `tokenLast4` (jamais le jeton), `restServiceActive`, `lastSubmissionAt`, `catchUpIntervalMin`, `failureCount`, `alertAfterFailures` | `GET /api/ingestion/connector` (R-KB-1, R-KB-6, R-KB-8) |
| Formulaires | `assetUid`, `name`, `versions[]` (numéro, date, état : active/archivée), `projectId`, `submissionCount`, `attachmentsPolicy` | `GET /api/ingestion/forms` ; découverte par l'API assets (R-KB-1) |
| Journal d'ingestion | `at`, `form`, `result`, `error`, `retryCount` | `GET /api/ingestion/runs` (R-KB-6) |
| Géographie | `label`, `occurrences`, `resolvedUnitId`, `resolvedUnitName`, `status`, `suggestions[]` | `GET /api/ingestion/quarantine` (R-GEO-3) |
| Référentiel | `unitId`, `level`, `nationalCode`, `iomCode`, `dhis2OrgUnitId`, `names[]`, `parentId`, `boundarySource`, `boundaryVintage` | `GET /api/geo/units` (R-GEO-1, R-GEO-4) |
| Sites | `siteId`, `name`, `type`, coordonnées, `unitId` | `GET /api/geo/sites` (R-GEO-2) |
| Seuils | `id`, `indicatorId`, `type` (`absolute`, `relative`, `silence`), `value`, `windowDays`, `scope` (unité, site, tous), `recipients[]`, `channel`, `minIntervalHours`, `active` | `GET/POST/PUT /api/analytics/thresholds` (R-AL-1 à R-AL-3, R-AL-8) |
| Alertes (historique) | `alertId`, `thresholdId`, `unit/site`, `raisedAt`, `acknowledgedBy`, `acknowledgedAt` | `GET /api/analytics/alerts` (R-AL-5) |
| Export | `target`, `status`, `trigger`, `mappings[]`, `lastRun`, `importSummary` | `GET /api/integrations/export-targets` ; `.../export-jobs` (R-IO-1 à R-IO-5, R-DH-3) |
| Rapports | `templates[]`, `ai.enabledByProject`, `ai.endpoint`, `ai.model`, `ai.credentialsSet` | `GET /api/integrations/report-settings` (R-RP-1, R-RP-6) |
| Utilisateurs | `name`, `email`, `role`, `projects[]`, `lastLoginAt`, `mfaEnabled`, `status` | `GET /api/core/users` (R-AC-1, R-AC-2) |
| Paramètres | `disclaimerText` (FR/EN), `retentionMonths` par projet, `sessionTimeoutMin`, `lockoutAttempts`, `passwordPolicy` | `GET/PUT /api/core/settings` (R-VW-1, R-NF-14, R-AC-5) |
| Audit | `at`, `actor`, `action`, `entity`, `previous`, `next`, `ip` | `GET /api/core/audit` (R-AC-3, R-NF-16) |

Les secrets (jeton KoBo, mot de passe DHIS2, clé IA) sont en écriture seule : après saisie, seul « enregistré » et les quatre derniers caractères sont visibles (R-NF-10).

## 4. États

| État | Comportement |
|---|---|
| Chargement | Squelette par section. |
| Connecteur : non configuré | Assistant : saisir l'URL du serveur et le jeton → test de connexion → découverte des formulaires. |
| Connecteur : erreur | Tag rouge « Erreur », dernière erreur lisible, compteur d'échecs consécutifs, seuil d'alerte par courriel. |
| Connecteur : déconnecté / jeton expiré | Tag orange pâle (`--warn-soft`, icône), action « Remplacer le jeton ». |
| DHIS2 : en attente | Tag orange pâle « Instance de test en attente » ; essai à blanc seulement ; envois réels désactivés tant que l'instance n'est pas validée. |
| Vide | « Aucune ligne » avec action (« Ajouter un seuil »). |
| Quarantaine vide | « Tous les lieux sont résolus. » |
| Erreur d'enregistrement | Message en ligne sous le champ ; le dialogue reste ouvert. |
| Droits insuffisants | Section absente ou en lecture seule avec explication. |
| Provisoire | Sans objet pour les données de configuration. Le bandeau de mode administration remplace le bandeau provisoire. |

## 5. Interactions

### 5.1 Connecteur KoBo (R-KB-1, R-KB-6, R-KB-7, R-KB-8)
- Champs modifiables : URL du serveur, jeton (champ masqué, « Remplacer »), intervalle de rattrapage, nombre d'échecs avant alerte courriel, destinataires.
- « Tester la connexion » : résultat en ligne (succès, code d'erreur lisible).
- **Formulaires KoBo** (maquette 08 du 25 nov. 2026, `docs/qa/ecarts-maquettes-20261125.md`) : bouton « Découvrir les formulaires » ; liste des formulaires à gauche, formulaire choisi à droite avec son projet (R-KB-1) et cinq onglets : vue d'ensemble, correspondance des champs, utilisation des données (indicateurs et vues qui lisent chaque champ, d'après la configuration enregistrée), versions (les versions archivées gardent la mention « données conservées », R-KB-4), journal.
- Politique des pièces jointes par projet : référencer seulement / copier dans la plateforme (R-KB-7).
- Le chemin technique (`GET /api/v2/assets/{uid}/data/`) de la maquette ne se montre pas en première ligne ; il est dans un bloc « Détails techniques » repliable.
- Journal d'ingestion : table filtrable (échecs seuls), bouton « Relancer le rattrapage ».

### 5.2 Géographie (R-GEO-1, R-GEO-3, R-GEO-4)
- **Quarantaine** : table libellé KoBo, occurrences, unité proposée, état. Pour chaque libellé non résolu : sélecteur d'unité avec **recherche** (autocomplétion sur le référentiel, pas une liste de trois valeurs), suggestions classées par ressemblance, bouton « Enregistrer la correspondance ». Option « Créer une variante de nom » : la correspondance devient un alias réutilisable pour les prochains imports. Action groupée sur plusieurs libellés proches (« Ambovombe Androy », « Ambovombe-Androy »).
- Après résolution : les enregistrements concernés sont réintégrés dans le flux (R-GEO-3 : jamais abandonnés ni devinés) ; confirmation « 63 enregistrements réintégrés ».
- **Référentiel** : table des unités (région, district, commune) avec codes national, IOM/DTM, DHIS2 et variantes de noms ; import CSV ; source et millésime des limites (R-GEO-4) en en-tête.
- **Sites de suivi** : liste et formulaire (nom, type, coordonnées sur mini-carte, unité de rattachement).

### 5.3 Seuils d'alerte (R-AL-1 à R-AL-8)
- Table : indicateur, règle, portée (pays, unité, site), destinataires, canal, intervalle minimal, état actif.
- « Ajouter » ouvre un dialogue : indicateur, type (**absolu** : dépasse X ; **relatif** : hausse de plus de X % sur N jours, défaut recommandé ; **silence** : aucune soumission depuis N heures), valeur, fenêtre, portée, destinataires, canal (courriel ; WhatsApp grisé « Phase 2 »), intervalle minimal entre deux notifications (R-AL-8). Aperçu de l'effet : « Aurait déclenché 3 alertes sur les 90 derniers jours » (recommandé, pas exigé).
- Édition en ligne ou dialogue ; chaque modification enregistre ancien et nouvel valeurs dans l'audit (R-AL-6).
- Historique des alertes et acquittement (R-AL-5) : sous-onglet.

### 5.4 Export sortant (R-IO-1 à R-IO-5, R-DH-*)
- Carte de la cible DHIS2 : état, URL de l'instance (config), authentification (compte de service, secret en écriture seule), **déclencheur configurable par projet** (manuel, planifié, à la publication) puisque la question 10 (qui autorise l'envoi) est ouverte, **mappage** indicateur → élément de données, unité → unité d'organisation, période → type de période (R-DH-2, R-IO-5), états exportables (défaut Validé et Publié, R-VW-4).
- Boutons « Essai à blanc » (génère la charge sans l'envoyer, R-IO-4) et « Envoyer maintenant ». Les envois sont réservés aux rôles autorisés.
- Liste des envois : date, périmètre, résultat, résumé d'import DHIS2 (R-DH-3), nombre de lignes, bouton « Réessayer » sans doublon (R-DH-4).
- Fichier plat (CSV, Excel) : disponible ; MIDAS : « Phase 2 », grisé.

### 5.5 Rapports et IA (R-RP-1, R-RP-5, R-RP-6)
- Dépôt de modèles DOCX et XLSX (téléversement, version, liste des placeholders détectés, aperçu d'erreurs).
- Fournisseur IA : endpoint, identifiant de modèle, identifiants (écriture seule), case « Autorisé pour le projet X » (désactivée par défaut). Bouton « Voir un exemple de charge utile ».

### 5.6 Utilisateurs et rôles (R-AC-1 à R-AC-5)
- Table : nom, courriel, rôle, projets, dernière connexion, MFA, état.
- « Inviter » : courriel, rôle, projets (accès par projet, additifs, sans héritage implicite, R-AC-1, R-AC-2) ; envoi d'un lien d'activation.
- Modification de rôle ou de projets : dialogue de confirmation ; changement journalisé (R-AC-3).
- Désactivation, réinitialisation du mot de passe, forçage MFA.
- Les **collecteurs** (enquêteurs) sont représentés, non authentifiés : ils apparaissent dans une liste séparée « Collecteurs (identités KoBo) » en lecture seule, et non comme des utilisateurs de la plateforme (la maquette les mélange).
- Paramètres : délai d'expiration de session, nombre d'échecs avant verrouillage, politique de mot de passe (R-AC-5, R-AC-4).

### 5.7 Journal d'audit (R-AC-3, R-NF-16)
- Table en lecture seule, append-only : date, acteur, action, objet, ancienne valeur, nouvelle valeur. Filtres : période, acteur, type d'action, objet. Recherche. Export CSV/XLSX. Conservation affichée (« conservé 5 ans » en dur dans la maquette : valeur paramétrable, voir R-NF-14).
- Aucune action de modification ou de suppression : aucun bouton, ni côté serveur.

### 5.8 Paramètres
- Texte de l'avertissement de données provisoires par langue (R-VW-1) avec aperçu.
- Rétention des données par projet (R-NF-14), procédure de suppression documentée (lien).
- Pays courant (affichage).

### 5.9 Règles communes
- Boutons d'enregistrement : « Enregistrer » désactivé tant que rien n'a changé ; confirmation et retour d'état.
- Toute action destructive (désactiver un utilisateur, supprimer un seuil, remplacer un jeton) passe par une boîte de confirmation.
- Les champs sensibles ne sont jamais renvoyés par l'API en clair.
- Une erreur de validation du serveur (422 `validation_failed`, `details: [{ path, message }]`) s'affiche **à côté du champ concerné** (« Valeur refusée par le serveur : … », `aria-invalid` et `aria-describedby`), avec en tête « Corrigez les champs signalés… » ; les erreurs sans champ correspondant sont listées sous ce message. Aide commune : `features/admin/field-errors.tsx` (`useFieldErrors`), branchée sur les formulaires utilisateur, seuil et nouveau projet.

### 5.10 Mise en route (instance vide)
Carte « Mise en route » en tête de la vue d'ensemble, tant qu'une étape reste à faire. Chaque étape lit son état en direct et mène à l'écran qui la termine ; elle n'apparaît qu'à qui détient le droit correspondant.

| Étape | Terminée quand | Source | Lien |
|---|---|---|---|
| Créer un projet | au moins un projet | `GET /api/core/projects` | boîte « Nouveau projet » (`POST /api/core/projects`) |
| Tester le connecteur KoBo | dernier test réussi | `GET /api/ingestion/connector` | `/admin/kobo` |
| Rattacher les formulaires | un formulaire rattaché à un projet | `GET /api/ingestion/forms` | `/admin/forms` |
| Correspondance des champs | chaque formulaire rattaché a une question de lieu | idem (`normalisation.place`) | `/admin/forms` |
| Référentiel géographique | au moins une unité importée | `GET /api/ingestion/units/completeness` | `/admin/geo` |
| Règle de regroupement | règle propre au projet (pas la règle par défaut) | `GET /api/core/datasets/batching` | `/validation` |
| Seuils d'alerte | au moins un seuil sur le projet en cours | `GET /api/analytics/thresholds` | `/admin/thresholds` |
| Comptes utilisateurs | plus d'un compte | `GET /api/core/users` | `/admin/users` |

La configuration SMTP n'est exposée par aucune API : pas d'étape (à ajouter quand une route la publiera). « Masquer la liste » la cache pour cet utilisateur dans ce navigateur (`localStorage`, clé `mdp_setup_dismissed:<id>`). Le lien `/admin?create=project` (écrans vides d'un administrateur) ouvre directement la boîte « Nouveau projet ».

### 5.11 Projets (vue d'ensemble)
Carte « Projets » pleine largeur, au-dessus de « Utilisateurs et rôles », visible avec le droit `project:create`. Tableau nom / code (`GET /api/core/projects`), compteur dans l'en-tête, et bouton « Nouveau projet » **toujours présent** (même boîte que l'étape « Créer un projet » de la mise en route, qui disparaît dès qu'un projet existe). Le projet créé devient le projet en cours de la barre de contexte. Modification et archivage : pas encore d'écran.

## 6. Responsive et accessibilité

**Responsive.**
- ≥ 1280 : navigation interne à gauche (200 px), contenu à droite sur une ou deux colonnes selon la section.
- 1024-1279 : navigation en onglets au-dessus du contenu.
- < 1024 : liste déroulante de section ; tables avec défilement interne ; dialogues plein écran < 720 px. L'administration est conçue pour ordinateur ; le téléphone est de repli.
- Tables larges : colonnes secondaires masquées (ou ligne extensible) sous 720 px.

**Accessibilité.**
- Tables : `caption`, `scope`, tri annoncé ; cellule d'action avec libellé complet (« Résoudre Katsepy »), pas seulement « Choisir… ».
- Les listes déroulantes de résolution portent `aria-label` (« Unité pour le libellé {label} ») ; la maquette n'en a pas.
- Formulaires : libellés, aide, erreurs liées (`aria-describedby`), `aria-invalid`.
- Statuts en texte + puce (« valide », « à résoudre », « Connecté ») ; jamais la puce seule.
- Jetons : champs masqués avec bouton « Afficher les 4 derniers caractères » ; pas de copie du secret.
- Dialogues : focus piégé, Échap, retour du focus.
- Contrastes : tag « Instance de test en attente » : fond `--warn-soft`, texte `--warn-ink` (6,11, 00 §2.3).

## 7. Textes FR / EN (clés i18n)

Espace `adm`.

| Clé | FR | EN |
|---|---|---|
| `adm.title` | Administration | Administration |
| `adm.subtitle` | Connecteurs, référentiels, seuils, utilisateurs et journal. | Connectors, reference data, thresholds, users and log. |
| `adm.banner` | **Mode administration.** Toute modification de seuil, de correspondance ou de rôle est journalisée. | **Administration mode.** Any change to a threshold, mapping or role is logged. |
| `adm.nav.kobo` | Connecteur KoBo | KoBo connector |
| `adm.nav.projects` | Projets et formulaires | Projects and forms |
| `adm.nav.geo` | Référentiel géographique | Geographic reference |
| `adm.nav.thresholds` | Seuils d'alerte | Alert thresholds |
| `adm.nav.export` | Export sortant | Outbound export |
| `adm.nav.reports` | Rapports et IA | Reports and AI |
| `adm.nav.users` | Utilisateurs et rôles | Users and roles |
| `adm.nav.settings` | Paramètres | Settings |
| `adm.nav.audit` | Journal d'audit | Audit log |
| `adm.kobo.title` | Connecteur KoboToolbox | KoboToolbox connector |
| `adm.kobo.status.connected` | Connecté | Connected |
| `adm.kobo.status.error` | Erreur | Error |
| `adm.kobo.server` | Serveur | Server |
| `adm.kobo.auth` | Authentification | Authentication |
| `adm.kobo.token` | Jeton de service | Service token |
| `adm.kobo.tokenValid` | valide | valid |
| `adm.kobo.tokenReplace` | Remplacer le jeton | Replace token |
| `adm.kobo.test` | Tester la connexion | Test connection |
| `adm.kobo.forms` | Formulaires | Forms |
| `adm.kobo.formsArchived` | v1 et v2 archivées, données conservées | v1 and v2 archived, data kept |
| `adm.kobo.refreshForms` | Actualiser depuis KoBo | Refresh from KoBo |
| `adm.kobo.mapToProject` | Associer à un projet | Map to project |
| `adm.kobo.realtime` | Temps réel | Real time |
| `adm.kobo.realtimeActive` | REST Service actif - dernière soumission il y a {minutes} min | REST Service active - last submission {minutes} min ago |
| `adm.kobo.catchUp` | Rattrapage | Catch-up |
| `adm.kobo.catchUpValue` | Toutes les {minutes} min, si une notification est manquée | Every {minutes} min, in case a notification is missed |
| `adm.kobo.failureAlert` | Alerter après {count} échecs consécutifs | Alert after {count} consecutive failures |
| `adm.kobo.attachments` | Pièces jointes | Attachments |
| `adm.kobo.attachments.reference` | Référencer seulement | Reference only |
| `adm.kobo.attachments.copy` | Copier dans la plateforme | Copy into the platform |
| `adm.kobo.runs` | Journal d'ingestion | Ingestion log |
| `adm.kobo.retry` | Relancer le rattrapage | Run catch-up now |
| `adm.kobo.technical` | Détails techniques | Technical details |
| `adm.export.title` | Export sortant | Outbound export |
| `adm.export.dhis2` | DHIS2 | DHIS2 |
| `adm.export.dhis2Pending` | Instance de test en attente | Test instance pending |
| `adm.export.targetNote` | Instance cible à confirmer : surveillance ou communautaire | Target instance to be confirmed: surveillance or community |
| `adm.export.trigger` | Déclencheur | Trigger |
| `adm.export.trigger.manual` | Manuel | Manual |
| `adm.export.trigger.scheduled` | Planifié | Scheduled |
| `adm.export.trigger.onPublish` | À la publication d'un lot validé | When a validated batch is published |
| `adm.export.content` | Contenu | Content |
| `adm.export.contentValue` | Agrégats par unité d'organisation et par semaine - aucune donnée individuelle | Aggregates by organisation unit and week - no individual data |
| `adm.export.mapped` | Éléments mappés | Mapped elements |
| `adm.export.states` | États exportables | Exportable states |
| `adm.export.dryRun` | Essai à blanc | Dry run |
| `adm.export.sendNow` | Envoyer maintenant | Send now |
| `adm.export.jobs` | Envois | Transfers |
| `adm.export.importSummary` | Résumé d'import | Import summary |
| `adm.export.flatFile` | Fichier plat | Flat file |
| `adm.export.flatFileValue` | CSV, Excel - disponible | CSV, Excel - available |
| `adm.export.midas` | MIDAS | MIDAS |
| `adm.export.phase2` | Phase 2 | Phase 2 |
| `adm.geo.title` | Correspondance géographique | Geographic mapping |
| `adm.geo.toResolve` | {count, plural, one {# à résoudre} other {# à résoudre}} | {count} to resolve |
| `adm.geo.help` | KoBo renvoie des libellés saisis à la main. Chaque libellé doit pointer vers une unité d'organisation avant tout envoi. | KoBo returns hand-typed labels. Each label must point to an organisation unit before any export. |
| `adm.geo.col.label` | Libellé KoBo | KoBo label |
| `adm.geo.col.occurrences` | Occ. | Occ. |
| `adm.geo.col.unit` | Unité | Unit |
| `adm.geo.col.state` | État | State |
| `adm.geo.choose` | Choisir… | Choose… |
| `adm.geo.search` | Rechercher une unité | Search for a unit |
| `adm.geo.resolved` | Résolu | Resolved |
| `adm.geo.unresolved` | À résoudre | To resolve |
| `adm.geo.saveMapping` | Enregistrer la correspondance | Save mapping |
| `adm.geo.alias` | Enregistrer comme variante de nom | Save as name variant |
| `adm.geo.reintegrated` | {count, plural, one {# enregistrement réintégré} other {# enregistrements réintégrés}} | {count, plural, one {# record reintegrated} other {# records reintegrated}} |
| `adm.geo.boundaries` | Limites : {source}, {vintage} | Boundaries: {source}, {vintage} |
| `adm.geo.empty` | Tous les lieux sont résolus. | All locations are resolved. |
| `adm.thr.title` | Seuils d'alerte | Alert thresholds |
| `adm.thr.add` | Ajouter | Add |
| `adm.thr.col.indicator` | Indicateur | Indicator |
| `adm.thr.col.rule` | Règle | Rule |
| `adm.thr.col.scope` | Portée | Scope |
| `adm.thr.col.recipients` | Destinataires | Recipients |
| `adm.thr.col.channel` | Canal | Channel |
| `adm.thr.type.absolute` | Absolu : dépasse {value} | Absolute: exceeds {value} |
| `adm.thr.type.relative` | Relatif : hausse de plus de {percent} % sur {days} jours | Relative: rise of more than {percent}% over {days} days |
| `adm.thr.type.silence` | Silence : aucune soumission depuis {hours} h | Silence: no submission for {hours} h |
| `adm.thr.minInterval` | Intervalle minimal entre deux notifications | Minimum interval between notifications |
| `adm.thr.channel.email` | Courriel | Email |
| `adm.thr.channel.whatsapp` | WhatsApp Business (phase 2) | WhatsApp Business (phase 2) |
| `adm.thr.note` | Courriel en phase 1 · WhatsApp Business en phase 2 · chaque modification est journalisée. | Email in phase 1 · WhatsApp Business in phase 2 · every change is logged. |
| `adm.thr.history` | Historique des alertes | Alert history |
| `adm.thr.ack` | Prendre en compte | Acknowledge |
| `adm.users.title` | Utilisateurs et rôles | Users and roles |
| `adm.users.invite` | Inviter | Invite |
| `adm.users.col.user` | Utilisateur | User |
| `adm.users.col.role` | Rôle | Role |
| `adm.users.col.projects` | Projets | Projects |
| `adm.users.col.lastLogin` | Dernière connexion | Last login |
| `adm.users.col.mfa` | MFA | MFA |
| `adm.users.collectors` | Collecteurs (identités KoBo) | Collectors (KoBo identities) |
| `adm.users.collectorsNote` | Représentés pour la traçabilité, sans accès à la plateforme. | Represented for traceability, with no access to the platform. |
| `adm.role.analyst` | Analyste pays | Country analyst |
| `adm.role.reviewer` | Validateur siège | HQ reviewer |
| `adm.role.manager` | Chef de projet | Project manager |
| `adm.role.admin` | Administrateur | Administrator |
| `adm.settings.disclaimerText` | Texte de l'avertissement de données provisoires | Provisional data disclaimer text |
| `adm.settings.retention` | Conservation des données | Data retention |
| `adm.settings.session` | Expiration de session (minutes) | Session timeout (minutes) |
| `adm.settings.lockout` | Verrouillage après {count} échecs | Lockout after {count} failed attempts |
| `adm.audit.title` | Journal d'audit | Audit log |
| `adm.audit.retention` | Conservé {years} ans | Kept for {years} years |
| `adm.audit.col.when` | Date | Date |
| `adm.audit.col.actor` | Acteur | Actor |
| `adm.audit.col.action` | Action | Action |
| `adm.audit.col.previous` | Ancienne valeur | Previous value |
| `adm.audit.col.next` | Nouvelle valeur | New value |
| `adm.audit.export` | Exporter le journal | Export log |
| `adm.audit.readOnly` | Ce journal ne peut être ni modifié ni supprimé. | This log cannot be edited or deleted. |
| `adm.reports.templates` | Modèles de rapport | Report templates |
| `adm.reports.upload` | Déposer un modèle | Upload a template |
| `adm.reports.ai` | Fournisseur d'IA | AI provider |
| `adm.reports.aiEndpoint` | Point d'accès (URL) | Endpoint (URL) |
| `adm.reports.aiModel` | Identifiant du modèle | Model identifier |
| `adm.reports.aiEnabled` | Autoriser pour ce projet | Allow for this project |
| `adm.secret.set` | Enregistré · se termine par {last4} | Saved · ends with {last4} |
| `adm.confirm.title` | Confirmer cette modification | Confirm this change |
| `adm.error.save` | L'enregistrement a échoué. | Saving failed. |
| `adm.toast.saved` | Modification enregistrée et journalisée | Change saved and logged |

## 8. Exigences SRS couvertes

| Exigence | Couverture |
|---|---|
| R-AC-1, R-AC-2 | Accès par utilisateur et par projet, additif |
| R-AC-3 | Audit de toute modification (seuils, rôles, correspondances, exports) |
| R-AC-4, R-AC-5 | Paramètres d'authentification, session, verrouillage ; MFA affiché |
| R-KB-1, R-KB-6, R-KB-7, R-KB-8 | Découverte des formulaires, journal et alerte d'échecs, pièces jointes, URL et jeton en configuration |
| R-KB-4 | Versions de formulaire archivées, données conservées |
| R-GEO-1 à R-GEO-4 | Référentiel avec codes et variantes, sites, quarantaine, source et millésime des limites |
| R-AL-1 à R-AL-8 | Seuils absolus et relatifs, par unité et site, journalisés, acquittement, intervalle minimal, canal abstrait |
| R-IO-1 à R-IO-5, R-DH-1 à R-DH-4 | Cible, mappage éditable, essai à blanc, déclencheur, résumés d'import, réémission sans doublon |
| R-VW-1 | Texte de l'avertissement configurable |
| R-VW-3 | Transitions configurables (renvoi à 04) |
| R-RP-1, R-RP-5, R-RP-6 | Modèles, IA par projet, fournisseur |
| R-NF-10, R-NF-16 | Secrets en écriture seule ; audit append-only et exportable |
| R-NF-14 | Rétention par projet |

## 9. Écarts maquette / SRS et recommandations

| # | Maquette | SRS | Recommandation |
|---|---|---|---|
| 1 | Une seule page de huit cartes ; toutes les actions (« Ajouter », « Inviter ») ne montrent qu'un toast « Disponible dans la version complète ». | §2.1 point 11 : console complète. | Console à sections (§2). Lots de développement à découper par section (ticket à créer par le scrum-master). |
| 2 | Découverte et association des formulaires absentes ; deux formulaires listés (FMR v3, FMS v3). | R-KB-1 : découverte par l'API assets, jamais en dur. | Table de découverte avec association au projet. |
| 3 | Pas de journal d'ingestion ni de seuil d'échecs consécutifs. | R-KB-6. | Journal et paramètre. |
| 4 | Pas de choix de politique des pièces jointes. | R-KB-7. | Paramètre par projet. |
| 5 | Le chemin API est affiché brut. | Non exigé. | Dans « Détails techniques ». |
| 6 | Correspondance géographique : libellés vers « Unité DHIS2 », liste de trois valeurs. Le SRS prévoit un **référentiel** unique (codes national, IOM, DHIS2, variantes de noms) vers lequel on mappe, pas une correspondance directe au DHIS2 ; DHIS2 est un identifiant du référentiel. | R-GEO-1, R-GEO-3. | Colonne « Unité » = référentiel interne ; l'identifiant DHIS2 en est un attribut. Recherche, alias, réintégration. |
| 7 | Chiffres incohérents : « 11 à résoudre » (en-tête de carte et tableau de bord) contre 4 lignes « à résoudre » dans le tableau, 1 sur la fiche d'un point, 1 dans le lot S11. | Cohérence. | Un seul compte, issu de la quarantaine. |
| 8 | Seuils : trois règles relatives (+50 %, +20 %, +100 % sur 7 jours) et une règle « aucune soumission depuis 48 h ». Pas de seuil absolu, pas de portée par unité ou site, pas d'intervalle minimal. | R-AL-2 (absolu et relatif), R-AL-3 (par unité et par site), R-AL-8. | Dialogue complet (§5.3). La règle « silence » n'est pas un indicateur au sens du SRS : à qualifier avec `backend-analytics` (type de règle supplémentaire, ou alerte d'ingestion R-KB-6). |
| 9 | Canal « Courriel » ; texte « WhatsApp Business en phase 2 ». | R-AL-7 : canal abstrait. | Conserver ; le sélecteur de canal est prêt pour l'ajout. |
| 10 | Pas d'acquittement ni d'historique d'alertes. | R-AL-5. | Sous-onglet. |
| 11 | Le déclencheur d'export est « À la publication d'un lot validé », fixe. Le contenu du DHIS2 (agrégats par unité et par semaine) est figé. | R-IO-4 : manuel, planifié, essai à blanc ; question 10 ; R-IO-5 : mappage éditable. | Paramètres par projet ; éditeur de mappage ; essai à blanc. Question 11 (instance DHIS2) bloque la partie connecteur ; maquette de l'état « en attente » conservée. |
| 12 | Aucun suivi des envois ni des résumés d'import. | R-DH-3, R-IO-3. | Liste des envois. |
| 13 | Utilisateurs : mélange d'utilisateurs authentifiés et de « 6 enquêteurs » collecteurs. Pas de MFA, d'état ni d'invitation fonctionnelle. | §3 : collecteurs non authentifiés ; R-AC-4 : MFA prêt. | Liste séparée des collecteurs, colonne MFA, statuts. |
| 14 | Pas de paramètres de session, de verrouillage, de rétention, d'avertissement provisoire. | R-AC-5, R-NF-14, R-VW-1. | Section Paramètres. |
| 15 | Journal : liste de 6 événements, rétention « 5 ans » en dur ; anciennes et nouvelles valeurs pas toujours présentes (« était +40 % » dans un cas). | R-AC-3 : acteur, horodatage, valeur précédente et nouvelle ; R-NF-16 : append-only et exportable. | Colonnes dédiées, filtres, export. La durée de conservation est un paramètre ; la valeur de 5 ans n'est pas confirmée (question 14). |
| 16 | Aucune gestion des projets (création, assignation d'utilisateurs, configuration). | §3 : le chef de projet « crée les projets ». | Section Projets et formulaires. À spécifier en détail (ticket à créer) ; aucune maquette n'existe. |
| 17 | Aucun dépôt de modèle ni configuration IA. | R-RP-1, R-RP-6. | Section Rapports et IA. |
| 18 | Pas de gestion de la dimension pays. | §2.3 : dimension présente, aucun écran multi-pays requis. | Pays affiché en lecture seule. |
| 19 | Terme « Connecté » présenté comme garanti. | Fiabilité. | Calculé à partir du dernier appel réussi ; horodatage visible. |

## 10. Points de coordination

- `backend-core` : utilisateurs, rôles, invitations, MFA-ready, paramètres, audit append-only et export.
- `backend-ingestion` : découverte, test de connexion, journal d'ingestion, quarantaine et alias.
- `backend-analytics` : types de seuils, portée, intervalle, acquittement.
- `backend-integrations` : cibles d'export, mappage, essai à blanc, résumés d'import, modèles, IA.
- `frontend-workflow-admin` : console à sections, composants de formulaire et de dialogue (00 §5.13).

## 11. Écarts maquette / charte IOM

| # | Maquette | Charte IOM | Décision |
|---|---|---|---|
| 1 | Tags « Connecté » et « Résolu » en vert ; puces `.ok` vertes. | Pas de vert. | Sarcelle `--ok` ; puce toujours accompagnée du mot. |
| 2 | Tags « Instance de test en attente », « À résoudre » en ambre (3,35). | Orange. | `--warn-soft` / `--warn-ink` (6,11) avec icône. |
| 3 | Champs de formulaire à bordure `#DDE3EA` (1,29). | Gris 550. | `--field-border` `#7E7E7E` (4,06). |
| 4 | Boutons « Ajouter », « Inviter » secondaires gris. | Boutons bleus. | Secondaire bordé `--brand`, texte `--brand` 700. |
| 5 | Texte `code` sur fond clair. | - | `code` 13 px `--ink` sur `--surface-2`. |
| 6 | Entrée de navigation « Administration » identique aux autres. | - | Inchangé ; accès restreint côté serveur. |

## 6. Navigation, accueil, hub d'administration et écran Projets (25 nov. 2026)

Référence : `docs/design/maquettes-20261125/` (neuf maquettes et `INSTRUCTIONS_CLAUDE.md`, décisions de la direction). Les chiffres et noms des maquettes sont fictifs : l'application n'affiche que des valeurs lues par ses API.

**Navigation.** Sur grand écran (≥ 1024 px), une seule liste, identique sur tous les écrans (`features/shell/nav.ts`, `SIDE_NAV`) :

| Entrée | Route | Remarque |
|---|---|---|
| Accueil | `/home` | nouveau |
| Projets | `/projects` | nouveau |
| Tableaux de bord | `/` | inchangé |
| Carte de mobilité | `/map` | la carte existante, en écran propre |
| Flux et analyses | `/fmp`, `/fms` | Points de suivi et Enquête santé, reliés par une bascule en tête d'écran |
| Données | `/collection` | nouveau : suivi de la collecte |
| Validation | `/validation` | inchangé (circuit non modifié) |
| Rapports | `/reports` | inchangé |
| Administration | `/admin` | hub de cartes |

Sur petit écran, la barre du bas garde ses six entrées et la rangée d'onglets de l'administration reste la façon de changer de section. Logo MDP en haut à gauche, un seul logo OIM au pied de la navigation (fichiers de `public/brand/`).

**Accueil** (`features/home/`, maquette 01). Projets accessibles, rounds en cours, points de suivi et alertes ouvertes, additionnés sur les projets que l'utilisateur peut lire, à partir des API des écrans correspondants. Un chiffre illisible pour un projet est sorti du total et l'écran dit que le total est partiel : il n'est jamais compté comme zéro. Bloc « Activité récente » réservé aux détenteurs de `audit:read_all`. Non repris de la maquette : la vignette cartographique par projet (aucune emprise géographique n'est rattachée à un projet aujourd'hui) et les blocs « Imports » (pas de notion d'import dans le produit).

**Administration** (`features/admin/AdminHub.tsx`, maquette 04). Cartes par rubrique (Collecte et intégrations, Données et territoires, Accès et sécurité, Système) avec une recherche ; seules les sections existantes et autorisées sont affichées (`nav.test.ts` vérifie l'alignement avec `ADMIN_SECTIONS`). L'état de la plateforme (mise en route, cartes de synthèse) reste dessous. Depuis une section, le titre « Administration » ramène au hub. Non repris : « Points de suivi » et « Modèles de rapport » comme écrans de réglage distincts (ils n'existent pas : les sites se gèrent dans le Référentiel géographique, les modèles dans Rapports).

**Données** (`features/collection/`, maquette 07). Formulaires KoBo du projet, lieux non résolus, échecs de réception, dernière réception, état de la connexion (connexion, réception automatique, rattrapage) et journal de collecte, chacun visible selon les droits. Non repris : la liste des soumissions une à une (aucune API ne les liste hors du circuit de validation ; à développer sans exposer de contenu personnel).

**Carte** (`features/map/MapPage.tsx`, maquette 03). La carte interactive existante (zoom, déplacement, sélection, couches, curseur de temps, vue en tableau), limitée au round en contexte, avec la mention « fond de carte de démonstration » tant qu'aucun fond officiel n'est configuré. Non repris à ce stade : flèches de flux proportionnelles entre sites, filtres de transport, volet de détail de la maquette.

**Actions de ligne.** `.ui-btngroup` : une barre d'icônes jointes sur une seule ligne (Utilisateurs, Seuils, Canaux, Projets, Rounds) ; elle ne passe jamais à la ligne.

**Projets** (`features/projects/`). Parcours : projet → rounds → formulaires et sources → données → analyses et rapports.

- `/projects` : liste des projets lisibles par l'utilisateur, compteurs actifs / archivés, actions par ligne (ouvrir, modifier, archiver ou rétablir). Les projets archivés sont masqués tant que la case « Afficher aussi les projets archivés » n'est pas cochée. **Aucune suppression** : un projet s'archive, avec confirmation, et se rétablit.
- `/projects/{id}` : fiche du projet. Elle montre ce qui est réellement rattaché, à partir des mêmes API que les écrans : rounds (`/api/core/projects/{id}/rounds`), formulaires KoBo associés (`/api/ingestion/forms?projectId=&mapped=true`), points de suivi (`/api/analytics/sites`), tableaux de bord enregistrés. Chaque bloc mène à l'écran correspondant en plaçant le projet (et le round, pour « Voir les chiffres ») en contexte.
- Création : après « Nouveau projet », l'utilisateur arrive sur la fiche, qui propose de créer le premier round. Aucun round n'est créé à sa place.
- Identifiants : le code du projet est généré à partir du nom et n'est affiché qu'à la demande (ou s'il doit être corrigé) ; l'identifiant d'un round n'est jamais saisi.
- Un projet archivé n'est plus proposé dans le sélecteur de projet de la barre haute ; il reste consultable depuis `/projects`.

Droits : lecture pour tout membre du projet ; créer (`project:create`) ; modifier, archiver, gérer les rounds (`project:update`). Le serveur vérifie chaque appel et journalise chaque écriture.

