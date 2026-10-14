-- Reverts 0077: distribution settings, deliveries and PDF copies are dropped (the versions themselves are kept).
ALTER TABLE report_runs DROP COLUMN IF EXISTS delivery_id;
ALTER TABLE report_runs DROP COLUMN IF EXISTS pdf_sha256;
ALTER TABLE report_runs DROP COLUMN IF EXISTS pdf_file_name;
ALTER TABLE report_runs DROP COLUMN IF EXISTS pdf_file;
ALTER TABLE report_runs DROP COLUMN IF EXISTS pdf_requested;

DROP TABLE IF EXISTS report_deliveries;

DROP INDEX IF EXISTS reports_next_run_idx;
ALTER TABLE reports DROP COLUMN IF EXISTS publish_watermark;
ALTER TABLE reports DROP COLUMN IF EXISTS last_scheduled_at;
ALTER TABLE reports DROP COLUMN IF EXISTS next_run_at;
ALTER TABLE reports DROP COLUMN IF EXISTS distribution;
