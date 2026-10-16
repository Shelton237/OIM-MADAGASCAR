-- Forms configured from an XLSForm file before the KoBo account exists (ADR-0023, docs/api/ingestion.md "XLSForm import").
-- Owner: ingestion (columns of `forms`; schema mirror packages/db/src/schema-ingestion.ts updated with data-core).
--
-- Additive only (expand/contract): the running version ignores the new columns and keeps working on the new schema.
--   source            where the form definition came from: 'kobo' (discovered through the API) or 'xlsform' (imported file).
--   xlsform_id_string `settings.id_string` of the imported XLSForm; the key used to recognise the same questionnaire among
--                     the KoBo assets once the connector is configured (asset `content.settings.id_string`).
--   attached_at       when an imported form was attached to its real KoBo asset (asset_uid replaced); NULL while offline.
ALTER TABLE forms ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'kobo';
ALTER TABLE forms ADD COLUMN IF NOT EXISTS xlsform_id_string text;
ALTER TABLE forms ADD COLUMN IF NOT EXISTS attached_at timestamptz;
ALTER TABLE forms ADD CONSTRAINT forms_source_chk CHECK (source IN ('kobo', 'xlsform'));
-- One offline form per questionnaire and country; after attachment the id_string stays for traceability.
CREATE UNIQUE INDEX IF NOT EXISTS forms_xlsform_id_string_uq ON forms (country_id, xlsform_id_string) WHERE xlsform_id_string IS NOT NULL;
