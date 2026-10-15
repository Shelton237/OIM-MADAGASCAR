-- Reverts 0080. Forms imported from an XLSForm keep their rows and versions; only their origin markers are dropped.
DROP INDEX IF EXISTS forms_xlsform_id_string_uq;
ALTER TABLE forms DROP CONSTRAINT IF EXISTS forms_source_chk;
ALTER TABLE forms DROP COLUMN IF EXISTS attached_at;
ALTER TABLE forms DROP COLUMN IF EXISTS xlsform_id_string;
ALTER TABLE forms DROP COLUMN IF EXISTS source;
