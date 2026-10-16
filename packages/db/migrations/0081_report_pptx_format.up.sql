-- PowerPoint report templates (ADR-0024). Owner: workflow-reports (data-core informed: constraint widening only).
-- Widening a CHECK is "expand" safe: the running version only writes docx and xlsx, which stay accepted, and a
-- rollback of the code leaves pptx rows unreadable by the old renderer but never violates the old constraint logic.
ALTER TABLE report_templates DROP CONSTRAINT IF EXISTS report_templates_format_chk;
ALTER TABLE report_templates ADD CONSTRAINT report_templates_format_chk CHECK (format IN ('docx', 'xlsx', 'pptx'));

ALTER TABLE report_deliveries DROP CONSTRAINT IF EXISTS report_deliveries_formats_chk;
ALTER TABLE report_deliveries ADD CONSTRAINT report_deliveries_formats_chk
  CHECK (formats <@ ARRAY['docx', 'xlsx', 'pptx', 'pdf']::text[] AND cardinality(formats) >= 1);
