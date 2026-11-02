# ADR-0019 — Gel des lots validés et indicateurs de qualité réels

- Statut : accepté le 2 nov. 2026 (Fabrice) : règle de réouverture appliquée ; à présenter à l'OIM lors de la recette. Proposé initialement (la règle de réouverture engage l'OIM : à confirmer par Fabrice, CLAUDE.md §8)
- Date : 2026-10-14 (migration 0075)

## Contexte
« Validé » doit vouloir dire quelque chose. La revue d'octobre 2026 a relevé quatre failles :

1. Une modification dans KoBo changeait en silence un chiffre déjà validé : la révision vivante reprenait le lot de la
   précédente même validé ou publié (ADR-0010, conséquence laissée ouverte), sans journal d'audit ; idem pour une
   suppression ou une restauration détectée par la réconciliation.
2. Complétude, promptitude et doublons n'existaient que dans la démonstration (champs `data_complete`, `delay_hours`,
   `duplicate_suspected` écrits par le générateur) : sur des données réelles ces indicateurs auraient affiché 0 %.
3. Les `quality_flags` étaient stockés mais inutilisés ; aucune règle de contrôle configurable (plage, format, valeur
   atypique).
4. Un chiffre publié ne pouvait pas être rattaché de façon fiable à ce qui le fonde : une version de rapport gardait les
   identifiants de lots et l'empreinte des valeurs, pas la composition des lots, qui peut changer.

Exigences : R-VW-1 à R-VW-6 (workflow), R-VW-5 (rien n'est modifié en silence après validation), R-KB-5, R-NF-1 (rien en
dur), R-RP-8 (état des données d'une version de rapport), R-AC-3 (historique).

Options envisagées pour une modification touchant un lot validé ou publié :
- (a) refuser la modification : impossible, KoBo reste la source et la donnée doit être à jour (ADR-0010) ;
- (b) garder l'état et seulement signaler (`changed_after_validation_at`) : le lot resterait « validé » et exportable
  alors que ce qui a été validé n'existe plus ;
- (c) garder la modification et renvoyer le lot en revue, comme une correction après validation (R-VW-5,
  `applyCorrectionRule`) : retenu.

## Décision
**Composition et gel.** La composition d'un lot est l'ensemble de ses soumissions utilisables (ADR-0010), calculée par la
fonction SQL `dataset_composition(lot)` : identifiants triés (ordre texte) et SHA-256 de ces identifiants joints par
`\n`. À l'entrée en `validated` ou `published`, une **photographie** est enregistrée dans `dataset_snapshots` (une ligne
par entrée, tableau `uuid[]` des identifiants, empreinte, auteur, date) et le lot porte `frozen_at` et
`composition_sha256` ; événement d'audit `dataset.snapshot`. En sortir remet `frozen_at` à NULL. Les lots déjà validés ou
publiés au moment de la migration sont photographiés tels quels (`trigger = 'backfill'`).

**Changement de source.** Toute modification d'une soumission (révision KoBo, suppression ou restauration détectée par la
réconciliation) appelle `noteSourceChange` dans **la même transaction** que la modification, qui est conservée :
- chaque lot contenant une des soumissions est verrouillé (ordre des identifiants) ;
- un lot gelé dont la composition ne correspond plus à sa photographie repasse en `under_review` **quelle que soit la
  configuration des transitions du projet** (même règle que R-VW-5), acteur système, motif « Modification KoBo après
  validation » : événements `dataset.transition` (déclencheur `source_change`) et `dataset.reopened` (empreintes avant et
  après, soumissions touchées), `changed_after_validation_at` renseigné jusqu'à la prochaine photographie, notification
  `dataset_changed_after_validation` aux relecteurs siège et à l'équipe pays ;
- un lot non gelé reçoit un événement `dataset.source_changed` pour son historique ;
- la soumission elle-même est journalisée : `submission.revised` (empreintes des contenus remplacés et du nouveau, jamais
  la charge utile), `submission.deleted_in_kobo`, `submission.restored_in_kobo`.
Le rattachement manuel reste refusé sur un lot validé ou publié ; le regroupement automatique ne touche jamais un lot
fermé (ADR-0012). Une correction après validation (`applyCorrectionRule`) renseigne aussi `changed_after_validation_at`.

**Indicateurs de qualité réels.** Calculés à la normalisation (ingestion et retraitement) et stockés en colonnes
(`submissions.delay_hours`, `completeness`, `duplicate_of` ; `submission_keys.duplicate_key`) :
- délai = heure d'envoi − heure d'observation, en heures, quand l'heure d'observation est connue ;
- complétude = part des questions obligatoires renseignées ; questions obligatoires = `normalisation.requiredFields`
  du formulaire, sinon les questions `required` du XLSForm hors répétition et sans condition `relevant` ; les questions
  exclues (données personnelles) ne comptent jamais ; drapeau `incomplete` sous 100 % ;
- doublon suspecté = même signature (`normalisation.duplicateKey` + date d'observation + lieu) qu'une soumission
  utilisable antérieure du projet, hors révisions de la même soumission KoBo ; drapeau `duplicate_suspected`.
`analytics_observations.data` expose `_delay_hours`, `_completeness`, `_complete` (yes/no), `_duplicate` (yes/no) et
`_flags` ; les indicateurs de qualité de la démonstration lisent ces clés.

**Règles de contrôle configurables.** `normalisation.rules` : `{field, kind: range|required|regex|outlier, min?, max?,
pattern?, zscore?}` ; chaque échec ajoute le drapeau `<kind>:<field>`. `outlier` compare à la moyenne et à l'écart type
des 5 000 dernières réponses utilisables de l'année (au moins 30, seuil |z| > 3 par défaut). Les drapeaux
`location_from_point` et `event_time_from_submission` sont informatifs ; tous les autres sont des anomalies (écran
Validation : étiquettes par enregistrement, filtre, compteurs dans l'en-tête du lot).

**Traçabilité.** Une version de rapport enregistre dans `dataState.datasets` les lots dont les enregistrements alimentent
ses chiffres (période et états demandés) avec l'empreinte de leur composition au moment de la génération ; l'audit
`report.generate.complete` et, pour les exports, le résumé du travail et l'audit `export.job.complete` les reprennent.

## Conséquences
- Un lot validé peut repasser en revue sans action humaine : c'est voulu, mais l'OIM doit le savoir (notification,
  bandeau « Modifié après validation », historique). Si l'OIM préfère l'option (b), il suffira de ne pas changer l'état
  dans `noteSourceChange` : à décider par Fabrice avec l'OIM (statut « proposé »).
- Les métriques des soumissions déjà stockées sont nulles jusqu'au retraitement du formulaire (runbook
  `docs/runbooks/qualite-des-donnees.md`). La photographie de rattrapage décrit la composition au moment de la migration,
  pas au moment de la validation.
- Un doublon garde son lien vers l'« original » même si celui-ci est ensuite supprimé dans KoBo ; une soumission plus
  ancienne arrivée en retard n'est pas reclassée (le retraitement le fait, dans l'ordre d'envoi).
- Le seuil des valeurs atypiques dépend de l'historique : le même enregistrement peut être signalé ou non selon le moment
  de son ingestion. C'est un signal pour la relecture, jamais un rejet.
- Une expression `regex` est saisie par un administrateur de formulaire : longueur limitée à 200, valeur testée tronquée
  à 1 000 caractères ; le risque d'expression catastrophique est accepté pour ce public.
- Le changement de la géographie par retraitement ou par résolution de la quarantaine ne rouvre pas un lot gelé (pas un
  changement de composition) : à traiter si l'OIM le demande.
