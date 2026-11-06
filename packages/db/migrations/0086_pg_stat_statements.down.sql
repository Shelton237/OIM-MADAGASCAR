-- Reverts 0086. Only the extension objects are dropped; the collected statistics are lost.
DROP EXTENSION IF EXISTS pg_stat_statements;
