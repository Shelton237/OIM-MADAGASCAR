-- Removes the read-only monitoring role (rollback of create-monitoring-role.sql). Stop postgres-exporter first.
-- Run as the database owner:
--   dc exec -T db sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < create-monitoring-role.down.sql
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mdp_monitoring') THEN
    EXECUTE format('REVOKE ALL ON DATABASE %I FROM mdp_monitoring', current_database());
    DROP OWNED BY mdp_monitoring;
    DROP ROLE mdp_monitoring;
  END IF;
END
$$;
