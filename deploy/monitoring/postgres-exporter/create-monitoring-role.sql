-- Read-only role of the monitoring stack (postgres-exporter), docs/runbooks/supervision.md §7.3.
-- Run by the operator as the database owner (POSTGRES_USER), never by a migration:
--   dc exec -T db sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < create-monitoring-role.sql
-- then set the password interactively (it is never written in a file of the repository or in a shell history):
--   dc exec db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "\password mdp_monitoring"'
-- Idempotent: can be run again after a schema change. Rollback: create-monitoring-role.down.sql.
--
-- Minimisation (R-NF-15): column-level grants only. The role can count jobs, exports, connectors and audit events,
-- read timestamps and states; it can never read a payload (pgboss.job.data/output, export_jobs.payload/artifact/
-- error), an e-mail address, an IP address or a submission.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mdp_monitoring') THEN
    CREATE ROLE mdp_monitoring LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION CONNECTION LIMIT 3;
  ELSE
    ALTER ROLE mdp_monitoring LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION CONNECTION LIMIT 3;
  END IF;
END
$$;

-- Every session of the role is read-only and short.
ALTER ROLE mdp_monitoring SET default_transaction_read_only = on;
ALTER ROLE mdp_monitoring SET statement_timeout = '10s';
ALTER ROLE mdp_monitoring SET lock_timeout = '2s';
ALTER ROLE mdp_monitoring SET idle_in_transaction_session_timeout = '30s';

-- Server statistics (pg_stat_database, pg_settings, locks...) for the default collectors of postgres-exporter.
-- pg_monitor is a predefined read-only role: it gives no access to the tables of the application.
GRANT pg_monitor TO mdp_monitoring;

DO $$
DECLARE
  db text := current_database();
BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO mdp_monitoring', db);
END
$$;

GRANT USAGE ON SCHEMA public TO mdp_monitoring;

-- pg-boss (schema created by the worker at its first start).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'pgboss') THEN
    GRANT USAGE ON SCHEMA pgboss TO mdp_monitoring;
    GRANT SELECT (name, state, start_after, completed_on) ON pgboss.job TO mdp_monitoring;
  ELSE
    RAISE WARNING 'schema pgboss not found: start the worker once, then run this script again';
  END IF;
END
$$;

-- DHIS2 exports (migration 0061).
GRANT SELECT (id, kind) ON export_targets TO mdp_monitoring;
GRANT SELECT (id, target_id, mode, status, next_attempt_at, created_at, started_at, finished_at) ON export_jobs TO mdp_monitoring;

-- KoBo connector and forms freshness (migrations 0021, 0070).
GRANT SELECT (id, code) ON countries TO mdp_monitoring;
GRANT SELECT (country_id, auth_status, catch_up_interval_min, consecutive_failures, last_webhook_at, last_catchup_at,
  updated_at) ON kobo_connectors TO mdp_monitoring;
GRANT SELECT (id, country_id, consecutive_failures) ON forms TO mdp_monitoring;

-- Authentication failures (audit actions auth.login_failed, auth.account_locked, auth.mfa_failed): action and time only.
GRANT SELECT (id, action, occurred_at) ON audit_events TO mdp_monitoring;
