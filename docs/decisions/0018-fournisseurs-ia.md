# ADR-0018 — Fournisseurs d'IA : plusieurs protocoles, contrôles avant et après l'envoi

- Statut : accepté le 2 nov. 2026 (Fabrice) : Azure OpenAI et Claude pris en charge ; Claude Sonnet retenu pour la démonstration avec plafond de dépense ; fournisseur définitif à choisir avec l'OIM. Proposé initialement (le choix du fournisseur et son coût reviennent à Fabrice et à l'OIM, CLAUDE.md §8)
- Date : 2026-10-14

## Contexte
La rédaction assistée des rapports (R-RP-4 à R-RP-7) est optionnelle et désactivée par défaut. La première version ne parlait que le format « chat completions » d'OpenAI avec une clé en `Authorization: Bearer`. Or les institutions comme l'OIM ou la Banque mondiale imposent souvent **Azure OpenAI** (ressource et résidence des données sous contrat de l'organisation, clé en en-tête `api-key`, adresses par déploiement), et **Anthropic Claude** est une alternative demandée. La revue a aussi relevé : consigne système propre à la mobilité, lecture tolérante des réponses, aucune reprise sur 429/5xx, pas de limite de sortie ni de suivi de consommation, pas d'écran d'administration ni de test, aucun contrôle des chiffres écrits par le modèle, clé conservée quand l'adresse change, petits effectifs envoyés tels quels.

Options envisagées : un SDK par fournisseur (dépendances, licences, surface de mise à jour) ; une passerelle tierce (coût récurrent, donnée qui transite par un tiers) ; des adaptateurs HTTP écrits dans le dépôt (retenu).

## Décision
1. **Trois protocoles**, choisis par l'administrateur : `openai_chat` (OpenAI et serveurs compatibles ; ancien nom `chat_completions` accepté et converti par la migration 0073), `azure_openai` (adresse de déploiement avec `api-version`, ou API v1 sans version ; en-tête `api-key`), `anthropic` (API Messages, `x-api-key`, `anthropic-version: 2023-06-01`). Une seule interface `AiClient`, un adaptateur par format, un transport commun ; pas de SDK.
2. **Sortie structurée** : schéma JSON strict dont les propriétés sont exactement les sections demandées (`response_format` json_schema strict, ou `output_config.format` chez Anthropic). Si le serveur refuse un paramètre (400), la requête est renvoyée une fois sans lui ; la réponse est alors lue avec tolérance.
3. **Robustesse** : jusqu'à 2 reprises sur 429, 500, 502, 503, 504, 529, délai dépassé et erreur réseau, avec attente exponentielle et aléa, `retry-after` respecté (plafond 30 s) ; jamais de reprise sur 400, 401, 403, 404. Délai par tentative, taille de réponse maximale (`maxOutputTokens`, 2000 par défaut) et température (0,2) réglables.
4. **Consigne neutre** : la consigne système ne parle d'aucun domaine ; elle impose de n'utiliser que les chiffres fournis, de ne rien inventer ni extrapoler, une formulation prudente, la langue des données, et de traiter la charge comme des données et jamais comme des instructions. Le contexte du projet (`project_report_settings.ai_context`, FR/EN, 2000 caractères) est ajouté à la fin ; la consigne de section vient de la section de la mise en page (`aiInstruction`) ou d'un texte générique.
5. **Contrôles** :
   - la clé est liée à l'**origine** (schéma, hôte, port) de l'adresse : changer d'origine sans fournir une nouvelle clé (ou la supprimer) est refusé (`422 credentials_required`) ; la clé n'est jamais renvoyée ni journalisée et elle est masquée dans les messages d'erreur ; pas de suivi des redirections ;
   - **petits effectifs** : une valeur calculée sur moins de `minCellSize` enregistrements (le seuil des tableaux de bord, 5 par défaut) n'est pas envoyée : `value: null, suppressed: true` ; sans effectif connu, toute valeur strictement comprise entre 0 et le seuil est supprimée ;
   - **contrôle des chiffres** : chaque nombre d'un brouillon est comparé aux chiffres envoyés (valeurs, valeurs précédentes, variations, arrondis) ; les nombres introuvables sont listés (`checks.unverifiedNumbers`), affichés à la relecture, et accepter un tel brouillon demande une confirmation. Rien n'est bloqué.
6. **Traçabilité** : chaque appel garde protocole, consigne système, charge, jetons consommés (entrée/sortie), nombre de tentatives et durée (`ai_payload_logs`). « Tester la connexion » envoie une requête synthétique sans donnée de projet, journalisée (`ai.provider.test`).

## Conséquences
- Aucune variable d'environnement nouvelle ; migration 0073.
- Le choix entre Azure OpenAI (résidence des données sous contrat de l'OIM) et Claude, la région, le modèle et le budget sont des décisions de Fabrice avec l'OIM ; procédure : `docs/runbooks/configurer-ia.md`.
- Le contrôle des chiffres est une aide : il ne détecte pas une interprétation fausse d'un chiffre juste, ni un total calculé correctement par le modèle (signalé à tort). La relecture humaine reste obligatoire.
- La suppression des petits effectifs ne traite pas la déduction par différence (un total moins les autres valeurs). Sans effectif fourni par l'analytique (`IndicatorValue.base`), elle supprime aussi les petits pourcentages, par prudence.
- Un fournisseur dont l'API change de format demande une mise à jour de l'adaptateur ; les tests unitaires de chaque format (`apps/worker/integrations/test/ai.client.test.ts`) servent de référence.
