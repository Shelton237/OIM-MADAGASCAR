-- Query statistics for performance follow-up (audit of 6 Nov. 2026, docs/runbooks/supervision.md §4 bis).
-- Additive and tolerant: the extension is created when the server offers it and the migration role may create it;
-- otherwise a notice is raised and nothing else changes. The statistics are collected only once the server preloads
-- the library (shared_preload_libraries=pg_stat_statements, deploy/docker-compose.prod.yml, effective when the db
-- container is recreated). pg_stat_statements normalises constants to $1, $2...: no parameter value is stored.
DO $do$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'pg_stat_statements') THEN
    BEGIN
      CREATE EXTENSION IF NOT EXISTS pg_stat_statements;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'pg_stat_statements is available but could not be enabled: %', SQLERRM;
    END;
  END IF;
END
$do$;
