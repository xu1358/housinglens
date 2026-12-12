-- Building map locations from NYC Building Footprints.
--
-- public.building.latitude/longitude come from complaint and violation records,
-- which NYC geocodes to the street centerline in front of the address. This table
-- stores a point inside each building's footprint instead, matched by BIN
-- (Building Identification Number). The API prefers these coordinates and falls
-- back to public.building when a building has no footprint match.
--
-- Created and loaded by scripts/load_building_locations.py (requires an account
-- with CREATE on schema public). That script also copies the SELECT grants of
-- public.building onto this table so every reader account can use it.

CREATE TABLE IF NOT EXISTS public.building_location (
    building_id BIGINT PRIMARY KEY REFERENCES public.building (building_id),
    bin BIGINT NOT NULL CHECK (bin > 0),
    latitude DOUBLE PRECISION NOT NULL CHECK (latitude BETWEEN 40.4 AND 41.0),
    longitude DOUBLE PRECISION NOT NULL CHECK (longitude BETWEEN -74.3 AND -73.6),
    source VARCHAR(30) NOT NULL DEFAULT 'footprint_interior_point'
);

SELECT COUNT(*) FROM building_location_staging;

INSERT INTO public.building_location (building_id, bin, latitude, longitude, source)
SELECT s.building_id::bigint, s.bin::bigint, s.latitude::float8, s.longitude::float8, s.source
FROM building_location_staging s
JOIN public.building b ON b.building_id = s.building_id::bigint;

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT DISTINCT grantee
           FROM information_schema.role_table_grants
           WHERE table_schema = 'public' AND table_name = 'building'
             AND privilege_type = 'SELECT' AND grantee <> current_user
  LOOP
    EXECUTE format('GRANT SELECT ON public.building_location TO %I', r.grantee);
  END LOOP;
END $$;

SELECT COUNT(*) FROM public.building_location;

SELECT grantee FROM information_schema.role_table_grants
WHERE table_name = 'building_location' AND privilege_type = 'SELECT';

DROP TABLE building_location_staging;

SELECT to_regclass('public.building_location_staging') AS staging,
       to_regclass('public.building_location')         AS final,
       (SELECT COUNT(*) FROM public.building_location) AS rows;

GRANT SELECT ON public.mv_q11_monthly, public.mv_q11_area_size TO guest;
