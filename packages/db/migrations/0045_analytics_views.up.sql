-- Production bindings of the analytics read interface (see 0040) on the ingestion and workflow tables:
--   submissions (0022) + admin_units / sites (0020) + forms (0021) + datasets / dataset_submissions (0002).
-- The column list and types of the three views are the contract; change the SELECT, never the columns.

CREATE VIEW analytics_units AS
  SELECT u.id,
         u.country_id,
         u.level,
         COALESCE(u.national_code, u.iom_code) AS code,
         u.name,
         u.parent_id
  FROM admin_units u
  WHERE u.status = 'active';

CREATE VIEW analytics_sites AS
  SELECT s.id,
         s.country_id,
         NULL::uuid AS project_id,                      -- sites are shared by the projects of a country
         s.code,
         s.name,
         s.type AS site_type,
         s.longitude AS lon,
         s.latitude AS lat,
         s.unit_id AS admin_unit_id,
         CASE WHEN s.active THEN 'active' ELSE 'inactive' END AS status
  FROM sites s;

-- One row per usable submission. Quarantined records (location not resolved) keep their place columns NULL: they
-- count in country totals but not in any unit. Records whose normalisation failed are not usable.
-- The state is the state of the lot the record belongs to; a record outside any lot is 'ingested'.
-- updated_at moves when the record is (re)normalised OR when its lot changes state, so that a validation
-- re-aggregates the lot (incremental refresh, 0042).
CREATE VIEW analytics_observations AS
  SELECT s.id,
         s.country_id,
         s.project_id,
         f.asset_uid AS form_key,
         COALESCE(s.event_at, s.submitted_at) AS observed_at,
         COALESCE(s.event_date, (s.submitted_at AT TIME ZONE 'Indian/Antananarivo')::date) AS observed_on,
         CASE u.level WHEN 'region' THEN u.id WHEN 'district' THEN u.parent_id WHEN 'commune' THEN g.id END AS region_id,
         CASE u.level WHEN 'district' THEN u.id WHEN 'commune' THEN p.id END AS district_id,
         CASE u.level WHEN 'commune' THEN u.id END AS commune_id,
         s.site_id,
         COALESCE(d.state, 'ingested') AS state,
         ds.dataset_id,
         s.payload || jsonb_build_object('_subject_count', s.subject_count) AS data,
         GREATEST(COALESCE(s.normalised_at, s.ingested_at), s.ingested_at, d.state_changed_at) AS updated_at
  FROM submissions s
  JOIN forms f ON f.id = s.form_id
  LEFT JOIN sites st ON st.id = s.site_id
  LEFT JOIN admin_units u ON u.id = COALESCE(s.unit_id, st.unit_id)
  LEFT JOIN admin_units p ON p.id = u.parent_id
  LEFT JOIN admin_units g ON g.id = p.parent_id
  LEFT JOIN dataset_submissions ds ON ds.submission_id = s.id
  LEFT JOIN datasets d ON d.id = ds.dataset_id
  WHERE s.project_id IS NOT NULL AND s.normalisation_status = 'ok';
