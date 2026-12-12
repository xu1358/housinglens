-- Footprint map points on public.building.
--
-- public.building.latitude/longitude come from complaint and violation records,
-- which NYC geocodes to the street centerline in front of the address. These
-- columns hold a point inside the building's footprint instead, matched by BIN
-- (Building Identification Number) to NYC Building Footprints. The API prefers
-- them and falls back to latitude/longitude when a building has no footprint match.
--
-- The BIN is used only while matching (scripts/load_building_locations.py) and is
-- not stored. Several Building IDs share one BIN, so storing it would add the
-- dependency bin -> footprint point on a non-key attribute and break 3NF/BCNF.
--
-- Run as a member of the role that owns public.building (housinglens_developer).
-- Safe to run more than once. Existing SELECT grants on public.building cover the
-- new columns.

-- 1. Columns
ALTER TABLE public.building
    ADD COLUMN IF NOT EXISTS footprint_latitude DOUBLE PRECISION
        CHECK (footprint_latitude BETWEEN 40.4 AND 41.0),
    ADD COLUMN IF NOT EXISTS footprint_longitude DOUBLE PRECISION
        CHECK (footprint_longitude BETWEEN -74.3 AND -73.6);

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'building_footprint_pair') THEN
        ALTER TABLE public.building ADD CONSTRAINT building_footprint_pair
            CHECK ((footprint_latitude IS NULL) = (footprint_longitude IS NULL));
    END IF;
END $$;

-- 2. Moving from the old separate table (public.building_location): copy, then drop it.
DO $$
BEGIN
    IF to_regclass('public.building_location') IS NOT NULL THEN
        EXECUTE $sql$
            UPDATE public.building b
            SET footprint_latitude = l.latitude, footprint_longitude = l.longitude
            FROM public.building_location l
            WHERE l.building_id = b.building_id
        $sql$;
        DROP TABLE public.building_location;
    END IF;
END $$;

-- 3. The BIN is not stored (see above).
ALTER TABLE public.building DROP COLUMN IF EXISTS bin;

-- 4. Fresh load instead: import data/locations/building_locations.csv into a table
-- named building_location_staging (columns building_id, bin, latitude, longitude,
-- source), then run:
--
-- UPDATE public.building b
-- SET footprint_latitude = s.latitude::float8, footprint_longitude = s.longitude::float8
-- FROM building_location_staging s
-- WHERE b.building_id = s.building_id::bigint;
-- DROP TABLE building_location_staging;
--
-- scripts/load_building_locations.py --load does this automatically.

-- 5. Check: about 350,000 buildings have a footprint point; the old table and the
-- bin column are gone.
SELECT COUNT(*) FILTER (WHERE footprint_latitude IS NOT NULL) AS with_footprint,
       COUNT(*) AS buildings,
       to_regclass('public.building_location') IS NOT NULL AS old_table,
       EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema = 'public' AND table_name = 'building'
                 AND column_name = 'bin') AS bin_column
FROM public.building;

-- Q11 cache views must be readable by the API account (guest).
GRANT SELECT ON public.mv_q11_monthly, public.mv_q11_area_size TO guest;
