DROP TABLE IF EXISTS form_choices;
DROP TABLE IF EXISTS form_fields;
ALTER TABLE forms DROP CONSTRAINT IF EXISTS forms_current_version_fk;
DROP TABLE IF EXISTS form_versions;
DROP FUNCTION IF EXISTS form_versions_protect();
DROP TABLE IF EXISTS forms;
DROP TABLE IF EXISTS kobo_connectors;
