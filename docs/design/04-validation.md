# 04 - Validation (`s-val`)

Ticket UX-05. Source : `docx/mdp-v2.html`, section `#s-val`, JS `LOTS`, `tagFor`, `renderLots`, `renderLotDetail`, `ROLES`. Exigences : §6 (R-VW-1 à R-VW-6), R-AC-3, R-IO-3, R-GEO-3, R-NF-16. Design system : `00-design-system.md` (§5.5 `StateTag`, §5.6 bandeau, §7 placement du bandeau, §5.13 commentaire).
Implémentation : `frontend-workflow-admin`. Back-end : `backend-core` (workflow, commentaires, audit).

---

## 1. Objectif et rôles

**Objectif.** Déplacer la validation dans l'outil : le siège voit les données dès leur arrivée, marquées provisoires, les relit, les commente et décide ; le bureau pays répond, corrige et publie. Seules les données validées ou publiées partent vers les systèmes externes (R-VW-4).

| Rôle (SRS §3) | Actions permises (par défaut, configurables par projet, R-VW-3) |
|---|---|
| Country Analyst | Voit les états Reçu, Provisoire, En revue, Rejeté ; marque un lot comme provisoire (le publie en lecture) ; soumet au siège ; répond et corrige ; commente |
| HQ Reviewer | Voit Provisoire et suivants ; commente à tous les niveaux ; valide ; rejette (motif obligatoire) |
| Project Manager | Voit ses projets ; déclenche la publication d'un lot validé (SRS §3) |
| Administrator | Lecture complète, configuration des transitions ; ne valide pas par défaut (voir écart 6) |

Visibilité des états par rôle : tableau §6.2 du SRS (Reçu : analyste ; Provisoire et En revue : analyste et siège ; Validé et Publié : tous ; Rejeté : analyste et siège).

## 2. Arbre des composants

> **Disposition en vigueur (maquette de référence 06 du 25 nov. 2026)** : barre projet / round et lien vers les rapports ; compteurs par état ; lots à gauche, lot choisi à droite dès 1280 px ; dans le lot : état, ligne Projet / Période / Soumissions, onglets Enregistrements / Échanges / Historique, actions au pied. Le circuit décrit dans cette fiche est inchangé ; les écarts sont tenus dans `docs/qa/ecarts-maquettes-20261125.md`.

```
ValidationPage
├─ DataStateBanner
├─ PageHeader  (h1 « Validation » + sous-titre)
├─ PipelineCard
│  ├─ StateCounters × 6   (Reçu · Provisoire · En revue · Validé · Publié · Rejeté)
│  └─ CycleTimeComparison (délai moyen réception → publication ; avant / après)
├─ MasterDetail
│  ├─ BatchTableCard (« Lots à traiter »)
│  │  ├─ StateFilter (select : Tous les statuts + 6 états)
│  │  └─ DataTable : Lot · Projet · Période · Soumissions · Statut · Dernière action
│  └─ BatchDetailCard
│     ├─ en-tête : identifiant, StateTag, période
│     ├─ DescriptionList : projet, soumissions, état/note
│     ├─ Tabs : Échanges · Enregistrements · Historique
│     │   ├─ CommentThreadList (fils, réponses, résoudre)
│     │   ├─ RecordList (enregistrements du lot, commentaires par enregistrement et par champ)
│     │   └─ AuditTimeline (R-AC-3)
│     ├─ CommentComposer (zone de texte, mention @)
│     └─ ActionBar (selon rôle et état)
├─ RejectDialog   (motif obligatoire)
└─ PublishDialog  (confirmation, état de l'export)
```

## 3. Données affichées (champ → source API)

Propositions, à figer par `backend-core` (workflow) ; contrats zod dans `packages/shared`.

| Élément | Champ | Source proposée |
|---|---|---|
| Compteurs d'états | `state`, `submissionCount` | `GET /api/core/datasets/summary?projectId=` |
| Comparaison de délais | `avgDaysIngestToPublish` (période courante), valeur de référence | idem (calculé à partir des événements d'audit) |
| Table des lots | `dataset.id`, `project.name`, `period.label`, `submissionCount`, `state`, `lastAction.label`, `lastAction.at`, `lastAction.actor` | `GET /api/core/datasets?state=&projectId=&page=` |
| Détail | `note` (message d'état), `exportStatus`, `blockers[]` | `GET /api/core/datasets/{id}` |
| Fils | `threadId`, `level` (dataset / record / field), `targetRef`, `author`, `role`, `createdAt`, `body`, `resolved`, `resolvedBy`, `replies[]` | `GET /api/core/datasets/{id}/comments` |
| Enregistrements | `submissionId`, résumé, état, `commentCount` | `GET /api/core/datasets/{id}/records` (agrégé, sans identité de répondant, R-NF-13) |
| Historique | `at`, `actor`, `from`, `to`, `reason` | `GET /api/core/audit?entity=dataset:{id}` |
| Actions autorisées | `allowedTransitions[]` | calculé côté serveur ; le front n'affiche que ce que le serveur autorise (R-NF-11) |

## 4. États de l'écran

| État | Comportement |
|---|---|
| Chargement | Squelette des compteurs, de la table (5 lignes) et du détail. |
| Vide (aucun lot) | « Aucun lot à traiter. Les lots apparaissent dès que les données arrivent de KoBo. » |
| Vide (filtre) | « Aucun lot dans l'état {state}. » + « Effacer le filtre ». |
| Pas de sélection | Le détail affiche « Sélectionnez un lot » ; sinon, par défaut, premier lot nécessitant une action de l'utilisateur. |
| Erreur | Message avec « Réessayer ». Une transition qui échoue : message en ligne dans l'action bar (« Le lot a été modifié par un autre utilisateur, actualisez ») avec contrôle de version optimiste. |
| Provisoire | L'écran traite des données non validées par nature ; le bandeau est conservé et rappelle la règle d'export. |
| Verrouillé | Lot Publié ou Rejeté : commentaires lisibles, actions désactivées avec la raison. |

### 4.1 Cycle de vie et transitions

États (SRS §6.2) et transitions par défaut. Toutes sont configurables par projet (R-VW-3) et auditées (R-AC-3).

| De | Vers | Qui (défaut) | Condition |
|---|---|---|---|
| Reçu | Provisoire | Country Analyst | Libération en lecture (le disclaimer devient visible) |
| Provisoire | En revue | Country Analyst | « Soumettre au siège » |
| En revue | Validé | HQ Reviewer | Aucun fil de commentaire non résolu bloquant (option) |
| En revue | Rejeté | HQ Reviewer | Motif obligatoire |
| Rejeté | Provisoire | Country Analyst | Après correction ou recollecte |
| Validé | Publié | Project Manager | Publication par le bureau pays (question 10 : qui autorise) |
| Validé ou Publié | En revue | Tout correctif | Une modification après validation renvoie le lot en revue avec trace (R-VW-5), jamais d'édition silencieuse |

## 5. Interactions

- **Compteurs d'états** : chaque compteur est un bouton qui applique le filtre d'état à la table (la maquette n'en fait qu'une présentation). Couleur et mot ; nombre en Noto Sans 600 tabulaire.
- **Filtre** : liste déroulante des états ; mémorisé dans l'URL (`?state=`).
- **Table** : clic ou Entrée/Espace sélectionne un lot (`aria-selected`) ; flèches haut/bas pour naviguer ; tri par colonne ; pagination côté serveur. Lien profond `?lot=` (permet de partager un lot par courriel de notification, R-VW-6).
- **Détail** : montre l'identifiant, le tag d'état, la période, le message d'état (par exemple « Envoi DHIS2 bloqué : 1 libellé géographique non résolu »), le fil de discussion, la zone de commentaire et les actions.
- **Commentaires (R-VW-2)** : trois niveaux : lot, enregistrement, champ. Fils avec réponses, attribuables (auteur, rôle, heure), **résolubles** (bouton « Marquer comme résolu », par le siège ou l'auteur ; fil replié, restaurable). Mention `@nom` avec liste de suggestions limitée aux utilisateurs du projet. Envoi : bouton + Ctrl/Cmd+Entrée. Les commentaires sont immuables ; on peut les corriger dans un délai court avec mention « modifié » (à valider). Notification par courriel selon les préférences de l'utilisateur (R-VW-6).
- **Commenter un enregistrement ou un champ** : depuis l'onglet « Enregistrements », bouton de commentaire sur une ligne (ou sur une valeur dans le détail d'un enregistrement). L'ancre est visible dans le fil (« Enregistrement 3f2a… · champ cas référé »).
- **Actions (R-VW-3)** :
  - Provisoire : « Soumettre au siège » (analyste ; l'administrateur par délégation). Autres rôles : bouton désactivé « En attente de l'équipe pays » avec la raison.
  - En revue : « Valider le lot » (siège) ; « Rejeter » (siège) ouvre un dialogue : motif obligatoire (liste de motifs + champ libre), enregistré dans l'audit. Autres rôles : « En revue au siège ».
  - Validé : « Publier » (chef de projet). Le libellé de la maquette (« Publier et transmettre vers DHIS2 ») couple publication et export, ce qui n'est pas conforme à R-IO-3/R-IO-4 : la publication change l'état ; l'export est une action séparée (planifiée ou manuelle, avec essai à blanc) pilotée depuis l'administration (06). Le dialogue de publication affiche l'état de l'export éventuel (« Export DHIS2 : en attente d'instance de test »).
  - Publié / Rejeté : aucune action de transition ; « Rouvrir » si une correction est nécessaire (R-VW-5), avec motif.
  - Les boutons désactivés disent pourquoi (texte adjacent, pas seulement l'opacité).
- **Confirmation** : toute transition ouvre un dialogue de confirmation (qui, quoi, conséquence) sauf « Soumettre » ; confirmation avec annulation possible dans une courte fenêtre est préférable à un double clic.
- **Toast** après action (« Lot validé », rôle `status`), et ligne ajoutée dans l'historique.
- **Mise à jour concurrente** : le détail se rafraîchit toutes les 30 s ou par événement serveur ; en cas de changement d'état par un autre utilisateur, bandeau « Ce lot a changé, actualiser ».
- **Comparaison de délais** : carte statique dans la maquette (« 119 j » contre « 3,4 j »). En production c'est un indicateur calculé (délai moyen réception → publication par période) avec la référence historique configurable ; ne s'affiche que si les données sont réelles (pas de chiffre figé).

### 5.1 Regroupement automatique en lots

Les soumissions KoBo arrivent sans lot ; sans lot, elles n'apparaissent pas dans la validation et ne sont jamais exportées. Une règle par projet les regroupe (contrat : `docs/api/workflow.md`, « Automatic batching ») : période jour, semaine ISO (lundi-dimanche) ou mois ; découpage aucun, par formulaire ou par point de suivi ; fuseau (défaut `Indian/Antananarivo`) pour dater les soumissions sans date d'événement normalisée ; état initial Reçu ou Provisoire (défaut Provisoire) ; modèle de code neutre en langue (défaut `{project}-{period}-{split}`, ex. `FMP-2026-2026-W10-mpx`). Défaut : hebdomadaire, par formulaire, automatique.

- **Panneau « Regroupement en lots »** sous les compteurs, visible si le serveur l'autorise (`dataset:manage` : analyste, chef de projet, administrateur) : nombre de soumissions sans lot, résumé de la règle, bouton « Regrouper maintenant » (désactivé quand tout est regroupé ; toast « 42 soumissions rattachées · 1 lot créé »), bouton « Modifier la règle » si `canConfigure` (`workflow:configure`) ouvrant un formulaire simple (période, découpage, fuseau, état initial, modèle, case « Regrouper automatiquement »). Les champs refusés par le serveur sont signalés (`aria-invalid`).
- **Tâche planifiée** toutes les 15 minutes (configurable) : chaque soumission sans lot rejoint le dernier lot ouvert (Reçu ou Provisoire) de sa période et de son découpage, créé au besoin. Une soumission déjà dans un lot n'est jamais déplacée ; les lots créés à la main ou par la démo ne sont jamais modifiés.
- **Arrivées tardives** : un lot en revue, validé, publié ou rejeté ne reçoit plus rien ; un lot complémentaire de la même période est créé (suffixe `-2`), tracé dans l'historique des deux lots.
- **Historique** : « Lot créé automatiquement (règle hebdomadaire) », « 12 soumissions rattachées automatiquement », « 3 arrivées tardives envoyées vers le lot complémentaire … » ; acteur « Système » pour la tâche planifiée, l'utilisateur pour « Regrouper maintenant ».

Clés i18n : `val.batching.*`, `val.history.autoCreated|autoCreatedBy|followUpOf|autoAttached|autoFollowup`, `val.lastAction.auto_created|auto_attached`.

## 6. Responsive et accessibilité

**Responsive.**
- ≥ 1280 : table à gauche (60 %), détail à droite (40 %) en vue maître-détail avec défilement indépendant. La maquette empile table puis détail ; sur 1366 × 768 le détail serait hors champ.
- 720-1279 : table au-dessus, détail dessous ; le détail s'ouvre au clic avec défilement automatique et bouton « Retour à la liste ».
- < 720 : liste en cartes (id, tag, période, nombre) ; détail en plein écran avec retour. Compteurs d'états : 3 par ligne (grille de la maquette).
- Barre d'actions collante en bas du détail sur mobile.

**Accessibilité.**
- Table : `caption`, `scope`, `aria-sort`, lignes avec `role="row"` standard, sélection par `aria-selected` et `tabindex` géré (une seule ligne dans l'ordre de tabulation, flèches à l'intérieur). Activation par Entrée **et** Espace (la maquette ne gère que Entrée).
- Les états sont toujours en mot (« Validé ») avec puce ; icône distincte recommandée pour l'impression en niveaux de gris.
- Fil de commentaires : liste ordonnée avec nom de l'auteur, rôle et date lisibles par lecteur d'écran ; état « résolu » annoncé.
- Dialogues : focus piégé, retour du focus à l'élément déclencheur, Échap ferme.
- Zone de commentaire : `<label>` visible ou `aria-label` ; hauteur extensible ; la maquette a un simple champ texte monoligne.
- `aria-live="polite"` pour confirmer une transition et pour l'arrivée d'un nouveau commentaire.
- Les boutons désactivés restent focalisables (`aria-disabled`) pour que la raison soit lisible.
- Dégradé rouge → vert de la carte de comparaison (à remplacer par un fond `--surface-2` neutre, la palette IOM n'ayant pas de vert et le dégradé étant inutile) : décoratif, texte intégral dans le contenu ; contraste texte/fond ≥ 4,5:1 en clair comme en sombre (vérifier `--ink-2` sur le dégradé).

## 7. Textes FR / EN (clés i18n)

Espace `val`. Les identifiants de lots, noms de projets, périodes et textes de commentaires sont des données.

| Clé | FR | EN |
|---|---|---|
| `val.title` | Validation | Validation |
| `val.subtitle` | Le siège annote ici, dans l'outil. Seules les données validées partent vers les systèmes nationaux. | HQ reviews here, inside the platform. Only validated data is sent to national systems. |
| `val.pipeline.aria` | Lots par état | Batches by state |
| `val.pipeline.count` | {count} | {count} |
| `val.cycle.before` | Round {round} par courriel : collecte close le {closed}, publication le {published} | Round {round} by email: collection closed on {closed}, published on {published} |
| `val.cycle.after` | Round {round} dans la plateforme : délai moyen réception → publication | Round {round} in the platform: average time from receipt to publication |
| `val.cycle.days` | {days} j | {days} d |
| `val.list.title` | Lots à traiter | Batches to process |
| `val.filter.aria` | Filtrer par statut | Filter by status |
| `val.filter.all` | Tous les statuts | All statuses |
| `val.col.batch` | Lot | Batch |
| `val.col.project` | Projet | Project |
| `val.col.period` | Période | Period |
| `val.col.submissions` | Soumissions | Submissions |
| `val.col.status` | Statut | Status |
| `val.col.lastAction` | Dernière action | Last action |
| `val.detail.project` | Projet | Project |
| `val.detail.submissions` | Soumissions | Submissions |
| `val.detail.state` | État | State |
| `val.detail.select` | Sélectionnez un lot | Select a batch |
| `val.tab.exchanges` | Échanges | Discussion |
| `val.tab.records` | Enregistrements | Records |
| `val.tab.history` | Historique | History |
| `val.comment.none` | Aucun commentaire pour l'instant. | No comments yet. |
| `val.comment.placeholder` | Écrire un commentaire… @ pour mentionner | Write a comment… @ to mention |
| `val.comment.aria` | Commentaire | Comment |
| `val.comment.send` | Envoyer | Send |
| `val.comment.reply` | Répondre | Reply |
| `val.comment.resolve` | Marquer comme résolu | Mark as resolved |
| `val.comment.reopen` | Rouvrir le fil | Reopen thread |
| `val.comment.resolved` | Résolu par {name} | Resolved by {name} |
| `val.comment.level.dataset` | Lot | Batch |
| `val.comment.level.record` | Enregistrement | Record |
| `val.comment.level.field` | Champ | Field |
| `val.action.submit` | Soumettre au siège | Submit to HQ |
| `val.action.validate` | Valider le lot | Validate batch |
| `val.action.reject` | Rejeter | Reject |
| `val.action.publish` | Publier | Publish |
| `val.action.reopen` | Rouvrir pour correction | Reopen for correction |
| `val.action.waitCountry` | En attente de l'équipe pays | Waiting for the country team |
| `val.action.waitHq` | En revue au siège | Under review at HQ |
| `val.action.waitPublish` | En attente de publication | Waiting for publication |
| `val.action.none` | Aucune action disponible | No action available |
| `val.dialog.reject.title` | Rejeter le lot {id} | Reject batch {id} |
| `val.dialog.reject.reason` | Motif du rejet (obligatoire) | Reason for rejection (required) |
| `val.dialog.reject.confirm` | Rejeter | Reject |
| `val.dialog.publish.title` | Publier le lot {id} | Publish batch {id} |
| `val.dialog.publish.body` | La publication rend ces données visibles à tous les utilisateurs autorisés. Elle ne déclenche pas d'envoi externe. | Publication makes this data visible to all authorised users. It does not trigger an external export. |
| `val.dialog.publish.exportState` | Export {target} : {status} | {target} export: {status} |
| `val.toast.submitted` | Lot soumis au siège | Batch submitted to HQ |
| `val.toast.validated` | Lot validé | Batch validated |
| `val.toast.rejected` | Lot rejeté | Batch rejected |
| `val.toast.published` | Lot publié | Batch published |
| `val.conflict` | Ce lot a changé depuis votre dernière lecture. | This batch has changed since you last loaded it. |
| `val.conflict.reload` | Actualiser | Refresh |
| `val.blocked.geo` | {count, plural, one {# lieu non résolu} other {# lieux non résolus}} : ces enregistrements sont en quarantaine. | {count, plural, one {# unresolved location} other {# unresolved locations}}: these records are quarantined. |
| `val.empty.none` | Aucun lot à traiter. | No batches to process. |
| `val.empty.filter` | Aucun lot dans l'état « {state} ». | No batch in state "{state}". |
| `val.error` | Impossible de charger les lots. | Unable to load batches. |
| `val.audit.event` | {actor} : {from} → {to} | {actor}: {from} → {to} |

Les libellés d'états viennent de `state.*` (00 §11).

## 8. Exigences SRS couvertes

| Exigence | Couverture |
|---|---|
| R-VW-1 | Bandeau et état affichés ; texte configurable |
| R-VW-2 | Commentaires lot, enregistrement, champ ; fils, attribuables, résolubles |
| R-VW-3 | Transitions par rôle, affichage conditionné par l'API, configurables en administration |
| R-VW-4 | Libellé d'export aux états Validé et Publié ; séparation de la publication et de l'export |
| R-VW-5 | « Rouvrir pour correction », retour en revue avec trace |
| R-VW-6 | Liens profonds depuis les courriels ; préférences par utilisateur (menu utilisateur) |
| R-AC-3 | Historique de chaque lot avec acteur, horodatage, état précédent et suivant |
| R-IO-3 | Export lié à l'état, journalisé (affichage de l'état de l'export) |
| R-GEO-3 | Enregistrements non résolus en quarantaine, pas de rejet silencieux |
| R-NF-11 | Actions proposées uniquement si le serveur les autorise |
| R-NF-13 | Liste d'enregistrements sans identité de répondant |

## 9. Écarts maquette / SRS et recommandations

| # | Maquette | SRS | Recommandation |
|---|---|---|---|
| 1 | Commentaires plats au niveau du lot ; pas de réponse, pas de résolution. | R-VW-2 : lot, enregistrement, champ ; fils ; résolubles. | Fils, résolution, ancres (§5). Onglet « Enregistrements ». |
| 2 | Le jeu d'états inclut « Reçu » mais le filtre de la maquette ne le propose pas ; « Rejeté » remplace « Rejected / Quarantined ». | §6.2 : six états dont Rejeté / Quarantaine. | Six options dans le filtre ; « Rejeté » pour un lot, « Quarantaine » pour des enregistrements isolés (R-GEO-3) ; libellé « Rejeté / En quarantaine » dans le compteur si les deux sont fusionnés. À confirmer avec `backend-core`. |
| 3 | La transition Provisoire → En revue est présentée comme « Soumettre au siège ». Le SRS définit Provisional comme « libéré pour consultation » et Under review comme « le siège commente activement ». | §6.2. | Maintenir la maquette (une seule action d'analyste). Ajouter l'action Reçu → Provisoire visible (libération en lecture) car aujourd'hui sans équivalent dans la maquette. |
| 4 | Le bouton « Publier et transmettre vers DHIS2 » couple publication et envoi. | R-IO-3, R-IO-4 : exports séparés, planifiés ou manuels, avec essai à blanc ; question 10 : qui autorise l'envoi (pays ou siège). | Séparer. Publication = état. Export = action de la couche d'export (06), avec déclencheur configurable par projet. |
| 5 | Le message « Envoi DHIS2 bloqué : 1 libellé non résolu » bloque la publication. | R-GEO-3 : les enregistrements non résolus sont mis en quarantaine ; R-VW-4 : seules les données exportables partent. | Un lot peut être validé et publié ; les enregistrements non résolus sont exclus de l'export et listés ; le blocage ne s'applique qu'à l'export. Si le client préfère le blocage, c'est une option de projet. À trancher (question 10 et 15). |
| 6 | L'administrateur peut tout faire (soumettre, valider, publier) dans le prototype. | §3 : l'administrateur gère comptes et configuration ; le siège valide. | Retirer le droit de valider à l'administrateur par défaut (séparation des tâches) ; délégation possible par configuration, journalisée. |
| 7 | Rôle « Chef de mission » : présent dans la maquette, absent du tableau des rôles du SRS (qui nomme Project Manager). | §3. | Recommandation : mapper Chef de mission sur Project Manager (publication). À confirmer avec le client (question 16 : relecteurs nommés et mode de travail). |
| 8 | Motif de rejet « demandé » dans un toast ; non enregistré. | §6.2 : raison enregistrée. | Dialogue avec motif obligatoire, audité. |
| 9 | Aucun historique d'audit par lot. | R-AC-3. | Onglet « Historique ». |
| 10 | Pas de notification (courriel) ni de préférences. | R-VW-6. | Menu utilisateur > préférences ; liens profonds. |
| 11 | Pas de gestion d'une correction après validation. | R-VW-5. | « Rouvrir pour correction ». |
| 12 | Carte « 119 j → 3,4 j » : chiffres de démonstration (le Round 2 n'a pas de date de publication). | Non exigé. | Indicateur calculé, masqué tant qu'il n'y a pas de données réelles. Retirer la formulation promotionnelle. |
| 13 | La notion de « lot » mêle périodes hebdomadaires (S11, S12, S13) et round entier (R1). | §5.2 : Dataset = lot nommé par période, projet et/ou site. | La règle de constitution des lots (hebdomadaire par projet ?) est une décision de produit à confirmer avec le client ; l'écran supporte les deux. Mis en œuvre (§5.1) : règle configurable par projet, défaut hebdomadaire par formulaire. |
| 14 | Détail sous la liste ; sur écran 1366 × 768 le détail est hors champ. | R-DB-8. | Maître-détail à partir de 1280 px. |
| 15 | Cases de suivi des comptes en lignes : compteurs de la maquette (Publié 3 121) additionnent des soumissions, les lots portent aussi des soumissions : cohérent, mais le « Reçu 58 » n'apparaît pas dans la table. | Cohérence. | Chaque compteur doit correspondre à un filtre qui retourne ces lots. |

## 10. Points de coordination

- `backend-core` : matrice de transitions configurable par projet, commentaires à trois niveaux avec fils et résolution, audit, contrôle de version optimiste (concurrence), liens profonds.
- `backend-integrations` : état de l'export lié au lot, essai à blanc.
- `frontend-workflow-admin` : composants `StateTag`, `CommentThread`, `ActionBar`, `ConfirmDialog` ; maître-détail responsive.

## 11. Écarts maquette / charte IOM

| # | Maquette | Charte IOM | Décision |
|---|---|---|---|
| 1 | Tags d'état : gris, ambre, bleu cobalt pâle, vert, vert plein, rouge. | Pas de vert ; orange, bleus, sarcelle, rouges. | Reçu gris ; Provisoire orange pâle ; En revue bleu pâle ; Validé sarcelle ; Publié bleu IOM plein ; Rejeté rouge pâle. Icône distincte par état (00 §5.5). |
| 2 | Carte de comparaison « 119 j → 3,4 j » en dégradé rouge → vert. | Palette sans vert ; message promotionnel. | Fond neutre ; indicateur calculé, valeur en Noto Sans 600. |
| 3 | Avatar siège blanc sur marine ; en sombre blanc sur `#CFDCF6` (1,38). | - | Fond `--brand-deep`, texte `--on-solid` (17,14 en clair, 10,77 en sombre avec `#000D29` sur `#AEC3E5`). |
| 4 | Bouton « Rejeter » texte rouge `#B3382B`. | Rouge 700. | Texte `--danger-ink` (8,24), bordure `--danger`. |
| 5 | Ligne sélectionnée cobalt pâle. | Bleu 40 `#D9E0F1`. | `--brand-soft` + barre gauche 3 px (forme en plus de la couleur). |
