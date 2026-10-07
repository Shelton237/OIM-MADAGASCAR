-- Geographic reference (R-GEO-1, R-GEO-2, R-GEO-4): administrative units with national / IOM-DTM / DHIS2 codes,
-- name variants, boundary source and vintage, monitoring sites located inside the units.
-- Owner: backend-ingestion. GeoJSON is the source of truth for geometries; PostGIS columns are added below
-- only when the extension is available (the application falls back to an in-process point-in-polygon test).

CREATE TABLE boundary_sets (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  country_id   uuid NOT NULL REFERENCES countries (id),
  name         text NOT NULL,
  source       text NOT NULL,                       -- who produced the file (e.g. national statistics office)
  vintage      text NOT NULL,                       -- year or release label of the boundaries
  licence      text,
  notes        text,
  is_current   boolean NOT NULL DEFAULT false,
  imported_by  uuid,
  imported_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX boundary_sets_current_uq ON boundary_sets (country_id) WHERE is_current;

CREATE TABLE admin_units (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  country_id          uuid NOT NULL REFERENCES countries (id),
  level               text NOT NULL,
  parent_id           uuid REFERENCES admin_units (id),
  name                text NOT NULL,
  name_key            text NOT NULL,                -- normalised name used for matching
  national_code       text,
  iom_code            text,                         -- IOM / DTM code
  dhis2_org_unit_id   text,
  boundary_set_id     uuid REFERENCES boundary_sets (id),
  geometry            jsonb,                        -- GeoJSON Polygon / MultiPolygon, WGS84
  bbox                double precision[],           -- [minLon, minLat, maxLon, maxLat]
  status              text NOT NULL DEFAULT 'active',
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT admin_units_level_chk CHECK (level IN ('region', 'district', 'commune')),
  CONSTRAINT admin_units_status_chk CHECK (status IN ('active', 'retired')),
  CONSTRAINT admin_units_root_chk CHECK ((level = 'region') = (parent_id IS NULL))
);
CREATE UNIQUE INDEX admin_units_national_uq ON admin_units (country_id, level, national_code) WHERE national_code IS NOT NULL;
CREATE UNIQUE INDEX admin_units_iom_uq ON admin_units (country_id, iom_code) WHERE iom_code IS NOT NULL;
CREATE UNIQUE INDEX admin_units_dhis2_uq ON admin_units (country_id, dhis2_org_unit_id) WHERE dhis2_org_unit_id IS NOT NULL;
CREATE INDEX admin_units_name_idx ON admin_units (country_id, level, name_key);
CREATE INDEX admin_units_parent_idx ON admin_units (parent_id);

-- The parent of a district is a region, the parent of a commune is a district.
CREATE FUNCTION admin_units_check_parent() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent_level text;
BEGIN
  IF NEW.parent_id IS NULL THEN RETURN NEW; END IF;
  SELECT level INTO parent_level FROM admin_units WHERE id = NEW.parent_id;
  IF NOT ((NEW.level = 'district' AND parent_level = 'region') OR (NEW.level = 'commune' AND parent_level = 'district')) THEN
    RAISE EXCEPTION 'invalid parent level % for a %', parent_level, NEW.level USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER admin_units_parent_chk BEFORE INSERT OR UPDATE OF parent_id, level ON admin_units
  FOR EACH ROW EXECUTE FUNCTION admin_units_check_parent();

-- Reference data is never deleted: a unit that disappears from a new boundary release is marked 'retired'.
CREATE FUNCTION ingestion_reject_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% rows are never deleted', TG_TABLE_NAME USING ERRCODE = '23001';
END $$;
CREATE TRIGGER admin_units_no_delete BEFORE DELETE ON admin_units FOR EACH ROW EXECUTE FUNCTION ingestion_reject_delete();

CREATE TABLE sites (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  country_id          uuid NOT NULL REFERENCES countries (id),
  code                text NOT NULL,
  name                text NOT NULL,
  name_key            text NOT NULL,
  type                text NOT NULL DEFAULT 'other',  -- point_of_entry, flow_monitoring_point, health_facility, other
  latitude            double precision NOT NULL,
  longitude           double precision NOT NULL,
  unit_id             uuid REFERENCES admin_units (id),
  unit_assignment     text NOT NULL DEFAULT 'none',   -- auto (point in polygon), manual, none (outside every polygon)
  iom_code            text,
  dhis2_org_unit_id   text,
  active              boolean NOT NULL DEFAULT true,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sites_lat_chk CHECK (latitude BETWEEN -90 AND 90),
  CONSTRAINT sites_lon_chk CHECK (longitude BETWEEN -180 AND 180),
  CONSTRAINT sites_assignment_chk CHECK (unit_assignment IN ('auto', 'manual', 'none'))
);
CREATE UNIQUE INDEX sites_code_uq ON sites (country_id, code);
CREATE INDEX sites_unit_idx ON sites (unit_id);
CREATE INDEX sites_name_idx ON sites (country_id, name_key);
CREATE TRIGGER sites_no_delete BEFORE DELETE ON sites FOR EACH ROW EXECUTE FUNCTION ingestion_reject_delete();

-- Accepted name variants (R-GEO-1). An alias points to a unit or to a site, never both.
CREATE TABLE location_aliases (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  country_id  uuid NOT NULL REFERENCES countries (id),
  unit_id     uuid REFERENCES admin_units (id),
  site_id     uuid REFERENCES sites (id),
  alias       text NOT NULL,
  alias_key   text NOT NULL,
  source      text NOT NULL DEFAULT 'manual',        -- import, manual, quarantine
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT location_aliases_target_chk CHECK ((unit_id IS NULL) <> (site_id IS NULL))
);
CREATE UNIQUE INDEX location_aliases_unit_uq ON location_aliases (country_id, alias_key, unit_id) WHERE unit_id IS NOT NULL;
CREATE UNIQUE INDEX location_aliases_site_uq ON location_aliases (country_id, alias_key, site_id) WHERE site_id IS NOT NULL;
CREATE INDEX location_aliases_key_idx ON location_aliases (country_id, alias_key);

-- Optional PostGIS acceleration. When the extension is present, geometry columns kept in sync with the GeoJSON
-- are added so that point-in-polygon runs in the database (R-GEO-2). Without it the application does the test itself.
DO $do$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'postgis') THEN
    BEGIN
      CREATE EXTENSION IF NOT EXISTS postgis;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'PostGIS is available but could not be enabled: %', SQLERRM;
    END;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'postgis') THEN
    EXECUTE 'ALTER TABLE admin_units ADD COLUMN geom geometry(MultiPolygon, 4326)';
    EXECUTE 'ALTER TABLE sites ADD COLUMN geom geometry(Point, 4326)';
    EXECUTE 'CREATE INDEX admin_units_geom_gix ON admin_units USING gist (geom)';
    EXECUTE 'CREATE INDEX sites_geom_gix ON sites USING gist (geom)';
    EXECUTE $f$CREATE FUNCTION admin_units_sync_geom() RETURNS trigger LANGUAGE plpgsql AS $b$
      BEGIN
        IF NEW.geometry IS NULL THEN NEW.geom := NULL;
        ELSE NEW.geom := ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON(NEW.geometry::text), 4326)), 3));
        END IF;
        RETURN NEW;
      END $b$$f$;
    EXECUTE 'CREATE TRIGGER admin_units_sync_geom BEFORE INSERT OR UPDATE OF geometry ON admin_units FOR EACH ROW EXECUTE FUNCTION admin_units_sync_geom()';
    EXECUTE $f$CREATE FUNCTION sites_sync_geom() RETURNS trigger LANGUAGE plpgsql AS $b$
      BEGIN
        NEW.geom := ST_SetSRID(ST_MakePoint(NEW.longitude, NEW.latitude), 4326);
        RETURN NEW;
      END $b$$f$;
    EXECUTE 'CREATE TRIGGER sites_sync_geom BEFORE INSERT OR UPDATE OF latitude, longitude ON sites FOR EACH ROW EXECUTE FUNCTION sites_sync_geom()';
  END IF;
END
$do$;
