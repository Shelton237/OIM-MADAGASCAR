# Qualité des données et gel des lots validés

Ce guide explique comment configurer les contrôles de qualité d'un formulaire KoBo, comment calculer les indicateurs de
qualité sur les soumissions déjà reçues et que faire quand un lot validé repasse en revue après une modification dans
KoBo. Décision : ADR-0019. API : `docs/api/ingestion.md` (« Data quality »), `docs/api/workflow.md` (« Frozen datasets »).

Qui : un **administrateur** de la plateforme (configuration des formulaires, retraitement) ; les **relecteurs siège** et
l'**équipe pays** pour les lots rouverts. Les règles elles-mêmes (questions obligatoires, signature de doublon, plages)
engagent l'OIM : les faire valider par Fabrice avec l'OIM avant de les activer.

## 1. Après le déploiement de la migration 0075

1. Les lots déjà **validés ou publiés** ont été photographiés tels quels par la migration (historique : pas d'événement ;
   `dataset_snapshots.trigger = 'backfill'`). Rien à faire.
2. Les soumissions déjà stockées n'ont **pas** de délai, de complétude ni de signature de doublon : les indicateurs
   « Complétude », « Promptitude » et « Doublons » ne les comptent pas (la complétude et la promptitude ont pour
   dénominateur les enregistrements dont la mesure est connue). Pour les calculer : **Administration › Formulaires KoBo**,
   formulaire, **Retraiter** (ou `POST /api/ingestion/forms/:id/reprocess`), formulaire par formulaire, après avoir
   configuré les réglages du § 2. Le retraitement d'un gros formulaire prend quelques minutes ; le journal d'ingestion
   indique la fin (`source: reprocess`).
3. Instance de démonstration : relancer `DEMO_SEED=1 pnpm db:seed-demo` ; les soumissions synthétiques sont réinsérées
   avec leurs colonnes de qualité (l'empreinte du jeu a changé), les chiffres affichés restent les mêmes.

## 2. Configurer un formulaire

Les réglages vivent dans `forms.normalisation` (même objet que la correspondance des champs). Tant que la console ne les
propose pas, les envoyer par l'API (`PATCH /api/ingestion/forms/:id`, corps `{ "normalisation": { ... } }` complet : lire
d'abord `GET /api/ingestion/forms/:id` et repartir de son `normalisation`). Exemple :

```json
{
  "requiredFields": ["lieu/region", "direction", "personnes"],
  "duplicateKey": ["enqueteur", "numero_fiche"],
  "rules": [
    { "field": "personnes", "kind": "range", "min": 1, "max": 200 },
    { "field": "numero_fiche", "kind": "regex", "pattern": "[A-Z]{2}-[0-9]{4}" },
    { "field": "personnes", "kind": "outlier", "zscore": 4 },
    { "field": "moyen_transport", "kind": "required" }
  ]
}
```

- `requiredFields` absent : ce sont les questions « required » du XLSForm (hors répétitions et hors questions
  conditionnelles). `[]` : pas de complétude. Les questions exclues (données personnelles) ne comptent jamais.
- `duplicateKey` : questions qui, avec la date d'observation et le lieu, identifient une observation. Ne pas y mettre une
  question exclue (elle est retirée avant le calcul : aucune signature ne serait calculée).
- Après tout changement : **retraiter** le formulaire pour l'appliquer aux soumissions déjà reçues.

## 3. Un lot validé est « Modifié après validation »

Quand une soumission d'un lot validé ou publié est modifiée, supprimée ou restaurée dans KoBo, la plateforme garde la
modification et repasse le lot **en revue** (bandeau « Modifié après validation » sur l'écran Validation, courriel
« Lot … modifié après validation » aux relecteurs siège et à l'équipe pays, historique du lot). Le lot ne part plus vers
les exports tant qu'il n'est pas revalidé.

1. Ouvrir le lot (lien du courriel ou **Validation**), onglet **Historique** : l'événement « Modifié après validation »
   indique le type de changement (révision, suppression, restauration) et le nombre d'enregistrements touchés.
2. Onglet **Enregistrements** : vérifier les enregistrements concernés (filtre « Seulement les enregistrements avec
   anomalie » si besoin).
3. Revalider normalement : une nouvelle photographie est prise, le bandeau disparaît. Un rapport généré avant garde
   l'empreinte de l'ancienne composition dans son état des données (`dataState.datasets`).

Un lot rouvert alors que personne n'a touché KoBo signale une suppression détectée par la réconciliation : vérifier dans
KoBo que la soumission a bien été supprimée (et pas seulement masquée au jeton de la plateforme).
