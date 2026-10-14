# Données personnelles : accès, effacement, conservation, audit

Procédure pour répondre à la demande d'une personne (loi 2014-038, R-NF-14, R-NF-15), régler les durées de conservation et durcir le journal d'audit. Décision : ADR-0022.

**Qui** : l'administrateur de la plateforme (permission `settings:manage`) pour les parties 1 à 3 ; Saturin pour les parties 4 et 5 (accès au serveur). Une demande qui engage l'OIM (refus, délai, données d'un tiers) passe par Fabrice.

## 1. Retrouver les données d'une personne

La plateforme ne connaît pas les personnes : elle stocke des soumissions KoBo. La demande doit donc être rattachée à une ou plusieurs soumissions.

1. Dans KoBo (projet concerné → Données → Tableau), retrouver la ou les soumissions de la personne (nom, téléphone, date, lieu, enquêteur…) et relever pour chacune **`_uuid`** (format UUID) et/ou **`_id`** (nombre). Les champs nominatifs sont exclus avant stockage dans la plateforme (ADR-0011) : la recherche par nom se fait dans KoBo, jamais dans la plateforme.
2. Console → Paramètres → « Demande d'accès ou d'effacement » : saisir le `_uuid` ou le `_id`, Rechercher. Le tableau liste toutes les révisions enregistrées (la soumission, ses versions modifiées dans KoBo), avec le formulaire, la date, l'état (en vigueur, remplacée ou supprimée dans KoBo) et l'état du contenu brut (conservé, minimisé, effacé). Le contenu n'est jamais affiché.
   - API équivalente : `GET /api/core/retention/submissions?koboUuid=<uuid>` ou `?koboId=<id>` (session administrateur).
3. **Demande d'accès** : la copie des réponses se fait depuis KoBo (export de la soumission). La plateforme n'ajoute que des données dérivées : lieu normalisé (unité administrative, site), date, effectifs ; elles se lisent par l'équipe technique avec la requête ci-dessous si la personne les demande.

```sql
-- Lecture seule, par Saturin, sur demande écrite de l'administrateur.
SELECT id, kobo_uuid, kobo_id, submitted_at, event_date, unit_id, site_id, subject_kind, subject_count, subject,
       (superseded_by IS NULL AND kobo_deleted_at IS NULL) AS live, payload_purge_kind
  FROM submissions
 WHERE kobo_uuid = '<uuid>' OR root_uuid = '<uuid>' OR deprecated_uuid = '<uuid>' OR kobo_id = <id>;
```

## 2. Effacer (droit à l'effacement)

1. Même écran : saisir un **motif** (référence de la demande, sans donnée personnelle : « Demande REF-2026-014 »), « Effacer le contenu », confirmer.
   - API : `POST /api/core/retention/submissions` avec `{ "koboUuid": "<uuid>", "reason": "Demande REF-…" }` (ou `koboId`).
2. Effet, pour **toutes** les révisions de la soumission : contenu brut remplacé par `{}`, nom de l'enquêteur, coordonnées GPS et références de pièces jointes effacés, corps en attente dans `ingestion_inbox` supprimé. Le lieu normalisé, la date et les effectifs restent dans les agrégats (données non nominatives). Événement d'audit `retention.erase_submission` (motif, nombre de révisions, identifiants internes ; jamais le contenu).
3. **Supprimer aussi la soumission dans KoBo** (sinon elle reste consultable à la source). La plateforme ne la réimporte pas (la clé `_uuid` est déjà connue) ; la réconciliation quotidienne la marquera « supprimée dans KoBo ».
4. Sauvegardes : les copies antérieures contiennent encore la donnée jusqu'à leur rotation (`docs/runbooks/reprise-apres-sinistre.md`). Le dire dans la réponse à la personne avec la durée de rotation ; après une restauration, refaire l'effacement (le motif est dans le journal d'audit : `action = 'retention.erase_submission'`).
5. Répondre à la personne et consigner la réponse dans le suivi de la demande (hors plateforme).

## 3. Régler les durées de conservation

Console → Paramètres → « Conservation des données personnelles », projet par projet (audité `retention.policy.update`). Valeurs par défaut :

| Donnée | Défaut | Effet de la purge (chaque nuit, 03:23 UTC, tâche `core.retention.purge`) |
|---|---|---|
| Contenu brut des révisions remplacées et des soumissions supprimées dans KoBo | 180 jours | remplacé par `{}`, enquêteur et pièces jointes effacés |
| Minimisation des contenus bruts anciens | désactivée | au-delà de N mois, seuls restent les identifiants KoBo et les questions lues par les indicateurs et la normalisation |
| Journal des envois à l'IA (`ai_payload_logs`) | 365 jours | lignes supprimées ; l'empreinte reste dans l'audit `ai.payload.send` |
| Notifications envoyées ou abandonnées (`notification_outbox`, `alert_notifications`) | 90 jours | lignes supprimées |
| Corps de webhook en attente (`ingestion_inbox`) | 7 jours | lignes supprimées (KoBo les garde ; le rattrapage les récupère) |

Chaque passage écrit un événement `retention.purge` (acteur système) avec les compteurs ; le contrôler dans Console → Audit. Activer la minimisation est **irréversible** : les filtres ponctuels sur des questions non utilisées par les indicateurs ne fonctionneront plus pour ces réponses ; une décision de Fabrice avec l'OIM est requise avant de l'activer en production.

## 4. Rôle de base dédié pour le journal d'audit (Saturin)

Les déclencheurs de la migration 0001 refusent `UPDATE`, `DELETE` et `TRUNCATE` sur `audit_events`, mais un rôle propriétaire peut les désactiver. En production, l'application doit se connecter avec un rôle **qui n'est pas propriétaire** des tables et qui n'a que `INSERT, SELECT` sur le journal. Les migrations restent exécutées par le rôle propriétaire (`POSTGRES_USER`).

```sql
-- Une fois, connecté en propriétaire (psql dans le conteneur db). Mot de passe : généré, rangé avec les autres secrets.
CREATE ROLE mdp_app LOGIN PASSWORD '<généré>';
GRANT CONNECT ON DATABASE mdp TO mdp_app;
GRANT USAGE ON SCHEMA public TO mdp_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO mdp_app;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO mdp_app;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO mdp_app;
-- Le journal : ajout et lecture seulement.
REVOKE UPDATE, DELETE, TRUNCATE ON audit_events FROM mdp_app;
-- Tables créées par les migrations suivantes (créées par le propriétaire).
ALTER DEFAULT PRIVILEGES FOR ROLE mdp IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO mdp_app;
ALTER DEFAULT PRIVILEGES FOR ROLE mdp IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO mdp_app;
-- pg-boss crée et gère son schéma : le worker garde ces droits.
GRANT ALL ON SCHEMA pgboss TO mdp_app;
GRANT ALL ON ALL TABLES IN SCHEMA pgboss TO mdp_app;
ALTER DEFAULT PRIVILEGES FOR ROLE mdp IN SCHEMA pgboss GRANT ALL ON TABLES TO mdp_app;
```

Puis : `DATABASE_URL` du web et du worker avec `mdp_app` (PgBouncer : utilisateur et mot de passe de `mdp_app`), la tâche de migration garde le propriétaire. Contrôle : `SELECT has_table_privilege('mdp_app', 'audit_events', 'UPDATE');` doit répondre `false`. À rejouer en recette après chaque migration qui crée un schéma (pas les tables : les privilèges par défaut s'en chargent).

Changement d'exploitation à planifier avec Fabrice (fenêtre de maintenance, test de retour arrière) ; à consigner dans `docs/ops/production-deployment.md` quand il est fait.

## 5. Copie quotidienne du journal d'audit hors base (Saturin)

1. Monter un volume persistant dans le conteneur du worker (exemple : `/var/lib/mdp/audit-export`), inclus dans les sauvegardes et non modifiable par l'application web.
2. `AUDIT_EXPORT_DIR=/var/lib/mdp/audit-export` dans `deploy/.env`, puis redéployer le worker.
3. Chaque nuit (00:47 UTC, tâche `core.audit.export`), le worker écrit `audit-AAAA-MM-JJ.ndjson` (un événement par ligne, jour UTC) et `audit-AAAA-MM-JJ.ndjson.sha256`. Un fichier existant n'est jamais réécrit ; les 7 derniers jours manquants sont rattrapés.
4. Vérifier : `sha256sum -c audit-AAAA-MM-JJ.ndjson.sha256` dans le répertoire. Une différence entre le fichier et la base pour un jour passé signale une altération : incident de sécurité (`docs/runbooks/reprise-apres-sinistre.md`, partie fuite).

Variable vide = export désactivé (aucune tâche planifiée).
