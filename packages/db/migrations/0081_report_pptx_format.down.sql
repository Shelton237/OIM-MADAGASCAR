-- Reverts 0081: the former constraints come back as NOT VALID, so that PowerPoint templates and deliveries already
-- stored are kept (nothing is deleted) while every new row must again be Word or Excel. Validate them once the
-- pptx rows have been removed by hand: ALTER TABLE ... VALIDATE CONSTRAINT ...
ALTER TABLE report_templates DROP CONSTRAINT IF EXISTS report_templates_format_chk;
ALTER TABLE report_templates ADD CONSTRAINT report_templates_format_chk CHECK (format IN ('docx', 'xlsx')) NOT VALID;

ALTER TABLE report_deliveries DROP CONSTRAINT IF EXISTS report_deliveries_formats_chk;
ALTER TABLE report_deliveries ADD CONSTRAINT report_deliveries_formats_chk
  CHECK (formats <@ ARRAY['docx', 'xlsx', 'pdf']::text[] AND cardinality(formats) >= 1) NOT VALID;
