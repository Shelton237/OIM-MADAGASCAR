# ADR-0010 — Cycle de vie des soumissions KoBo : révisions, suppressions, statut

- Statut : accepté
- Date : 2026-10-13 (migration 0070)

## Contexte
Dans KoBo, une soumission modifiée reçoit un nouvel `_uuid` (même `meta/rootUuid`, même `_id`) ; une soumission peut être supprimée ; l'OIM peut lui donner un `_validation_status`. Sans traitement, on comptait des doublons et des données supprimées.

## Décision
- Une soumission KoBo = une seule **révision vivante** ; les autres sont marquées `superseded_by` (conservées pour l'audit), la vivante reprend le lot de la précédente.
- **Réconciliation** quotidienne par formulaire (`ingestion.reconcile`) : suppressions (suppression logique `kobo_deleted_at`, restauration si la ligne réapparaît), `validation_status`, récupération des révisions manquantes. Garde-fou : rien n'est supprimé si plus de la moitié d'un formulaire disparaît d'un coup (alerte à la place).
- **Ligne utilisable** = `superseded_by IS NULL AND kobo_deleted_at IS NULL`. La vue `analytics_observations` applique ce filtre ; toute autre lecture directe aussi.

## Conséquences
- Une révision peut rejoindre un lot déjà validé sans nouvelle validation : décision de workflow à prendre avec l'OIM (`docs/roadmap.md`).
- `_last_edited` n'est pas utilisé (pas fiable sur toutes les versions de KoBo) : la comparaison des listes suffit, avec un délai d'un intervalle de réconciliation.
