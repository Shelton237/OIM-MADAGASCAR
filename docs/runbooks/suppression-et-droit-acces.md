# Données personnelles : accès, effacement, conservation, audit

Procédure pour répondre à la demande d'une personne (loi 2014-038, R-NF-14, R-NF-15), régler les durées de conservation et durcir le journal d'audit. Décisions : ADR-0022, ADR-0027.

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

Console → Paramètres → « Conservation des données personnelles », projet par projet (audité `retention.policy.update`). Tant qu'aucune politique n'est enregistrée pour un projet, l'écran affiche une bannière « politique par défaut, à valider par le responsable des données » et la purge applique les valeurs ci-dessous (ADR-0027).

### Durées par défaut et qui décide

| Donnée | Défaut | D'où vient le défaut | Qui décide | Effet de la purge (chaque nuit, 03:23 UTC, tâche `core.retention.purge`) |
|---|---|---|---|---|
| Contenu brut des révisions remplacées et des soumissions supprimées dans KoBo | 180 jours | code (`RETENTION_DEFAULTS`) | OIM (responsable des données) via Fabrice ; l'administrateur enregistre la politique | remplacé par `{}`, enquêteur et pièces jointes effacés |
| Minimisation des contenus bruts anciens | **24 mois** | `RETENTION_RAW_PAYLOAD_MONTHS_DEFAULT` (vide = 24 ; `0` = conserver sans limite) | OIM via Fabrice : valeur du déploiement (Saturin, `deploy/.env`) **ou** politique par projet (administrateur) | au-delà de N mois, seuls restent les identifiants KoBo et les questions lues par les indicateurs et la normalisation ; enquêteur effacé |
| Journal des envois à l'IA (`ai_payload_logs`) | 365 jours | code | OIM via Fabrice | lignes supprimées ; l'empreinte reste dans l'audit `ai.payload.send` |
| Notifications envoyées ou abandonnées (`notification_outbox`, `alert_notifications`) | 90 jours | code | OIM via Fabrice | lignes supprimées |
| Corps de webhook en attente (`ingestion_inbox`) | **48 heures** | `INBOX_FALLBACK_TTL_HOURS` (1 à 168) | exploitation (Saturin) ; non réglable par projet | lignes supprimées toutes les heures (`ingestion.inbox-purge`, puis filet quotidien) ; KoBo les garde, le rattrapage les récupère |

Une politique enregistrée avec « conserver » (`rawPayloadMonths = null`) prime sur la valeur du déploiement. La minimisation est **irréversible** : les filtres ponctuels sur des questions non utilisées par les indicateurs ne fonctionneront plus pour ces réponses. Avant le branchement OIM, Fabrice fait acter la durée avec l'OIM, puis l'administrateur enregistre une politique pour **chaque** projet (la bannière disparaît) ; jusque-là, poser `RETENTION_RAW_PAYLOAD_MONTHS_DEFAULT=0` reproduit l'ancienne conservation sans limite, de façon visible.

### Boîte d'attente du webhook et champs exclus

Depuis ADR-0027, le récepteur applique la liste `excludeFields` du formulaire **avant** d'écrire dans `ingestion_inbox`, dès que le formulaire est connu et rattaché à un projet. Un corps reçu pour un formulaire inconnu (découverte pas encore faite) ou non rattaché est stocké tel quel, marqué `raw_personal_data_possible` et traité en priorité. Contrôle (lecture seule, Saturin) :

```sql
-- Corps en attente sans exclusion appliquée : doit rester vide en marche normale.
SELECT id, form_id, received_at, expires_at FROM ingestion_inbox WHERE raw_personal_data_possible ORDER BY received_at;
```

Des lignes qui s'accumulent ici signifient qu'un formulaire reçoit des données sans être rattaché : Console → Formulaires KoBo, rattacher le formulaire et valider ses champs exclus avec le point focal, puis « Retraiter » le formulaire. **L'exclusion est définitive** : un champ exclu à la réception n'est pas dans la plateforme ; le décocher ne vaut que pour les soumissions reçues ensuite, et « Retraiter » ne le restaure pas (l'original reste dans KoBo).

### Prouver qu'une purge a eu lieu

1. Console → Audit, action `retention.purge` (acteur système, un événement par nuit) : les compteurs `supersededErased`, `minimised`, `minimisedByDefault`, `projectsOnDefaults`, `aiLogsDeleted`, `notificationsDeleted`, `alertNotificationsDeleted`, `inboxDeleted` et, sous `defaults`, les valeurs par défaut en vigueur ce soir-là. Un `projectsOnDefaults` non nul = des projets attendent encore une décision.
2. Requêtes de contrôle (lecture seule, Saturin) :

```sql
-- Dernier passage et ses compteurs.
SELECT created_at, new_value FROM audit_events WHERE action = 'retention.purge' ORDER BY id DESC LIMIT 1;
-- Rien ne devrait dépasser les délais : contenus bruts remplacés/supprimés encore présents au-delà de la politique.
SELECT s.project_id, count(*) FROM submissions s
  LEFT JOIN retention_policies rp ON rp.project_id = s.project_id
 WHERE (s.superseded_by IS NOT NULL OR s.kobo_deleted_at IS NOT NULL) AND s.payload_purge_kind IS DISTINCT FROM 'erased'
   AND COALESCE(s.superseded_at, s.kobo_deleted_at, s.lifecycle_changed_at, s.ingested_at) < now() - make_interval(days => COALESCE(rp.superseded_payload_days, 180))
 GROUP BY 1;
-- Contenus bruts anciens non minimisés (24 = valeur du déploiement si RETENTION_RAW_PAYLOAD_MONTHS_DEFAULT est vide).
SELECT s.project_id, (rp.project_id IS NULL) AS on_defaults, count(*) FROM submissions s
  LEFT JOIN retention_policies rp ON rp.project_id = s.project_id
 WHERE s.payload_purged_at IS NULL
   AND s.submitted_at < now() - make_interval(months => COALESCE(rp.raw_payload_months, CASE WHEN rp.project_id IS NULL THEN 24 END))
 GROUP BY 1, 2;
-- Boîte d'attente : rien au-delà de la durée de secours.
SELECT count(*) FILTER (WHERE expires_at < now()) AS expired, count(*) AS waiting, min(received_at) AS oldest FROM ingestion_inbox;
```

Un résultat non vide aux deuxième et troisième requêtes le lendemain d'une purge signale une purge qui n'a pas tourné (worker arrêté, `RETENTION_PURGE_CRON` invalide) : vérifier les journaux du worker (`retention purge done`, `retention defaults in force`) et `docs/runbooks/supervision.md`.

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
