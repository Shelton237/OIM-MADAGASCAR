# Décisions et informations à obtenir — OIM/Ministère

Ne jamais considérer ces éléments comme validés simplement parce qu'un agent, le SRS initial ou l'AMI en parle. Le contrat signé et ses annexes font foi lorsque accessibles; archiver la source et la date de décision hors secrets.

| ID | Question | Pourquoi | État |
|---|---|---|---|
| EXT-01 | Quels systèmes DTM/FMP et quelles versions doivent échanger ? | Connecteurs à implémenter | À confirmer |
| EXT-02 | Sens des flux : MDP → DHIS2 seulement, retour DHIS2 → MDP ou bidirectionnel ? | Architecture et risques | À confirmer |
| EXT-03 | Agrégats seulement ou données individuelles ? | Confidentialité et modèle de données | À confirmer, **aucun flux individuel par défaut** |
| EXT-04 | Indicateurs, définitions, dénominateurs, ventilations et seuils de diffusion ? | Dictionnaire et mapping | À confirmer |
| EXT-05 | Instance DHIS2, URL de test, version, compte de service, privilèges et contraintes réseau ? | Recette et exploitation | À confirmer, **ne jamais publier les credentials** |
| EXT-06 | UID des dataElements, categoryOptionCombos, attributeOptionCombos, orgUnits et dataSets ? | Correspondances fiables | À confirmer |
| EXT-07 | Périodes et unités géographiques pertinentes (Analamanga, Boeny, autres) ? | Périodicité, validation territoriale | À confirmer |
| EXT-08 | Politique de modification/suppression des données déjà importées ? | Éviter un DELETE national involontaire | À confirmer; futur labo réglé sans suppressions automatiques |
| EXT-09 | Qui approuve et qui reçoit les données, quel workflow de validation et quelle responsabilité ? | RBAC, audit, accord institutionnel | À confirmer |
| EXT-10 | Hébergement, localisation, durée de conservation, sécurité, responsabilité et partage ? | Gouvernance et DPIA | À confirmer |
| EXT-11 | Volumétrie, SLA, disponibilité, exploitation, support, RPO et RTO ? | Sizing, monitoring et coûts | À confirmer |
| EXT-12 | Recette pilote, acceptation, transfert sources/licence des composants préexistants CBC ? | Livraison contractuelle et PI | À confirmer |

## Conventions de décision

Un arbitrage ne peut être déclaré « Décidé » qu'avec: auteur responsable, date, référence explicite (CR d'atelier ou annexe contractuelle), impact technique, PR/tâches affectées. Les agents peuvent proposer, pas substituer leur avis à celui des parties.
