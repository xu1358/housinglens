const { getPool } = require('./db');

// Map point for a building: a point inside its footprint when one is loaded
// (sql/building_footprint.sql), otherwise the street-centerline coordinates.
//
// Footprint points live in public.building.footprint_latitude/longitude. While a
// database still has the older separate public.building_location table, that is
// used instead. Until the columns exist this is re-checked every 30 seconds, so
// running the migration takes effect without restarting the API.
const RECHECK_MS = 30 * 1000; // short, so dropping the old table is noticed quickly
let source = null; // 'columns' | 'table' | 'none'
let checkedAt = 0;

async function footprintSource() {
  if (source === 'columns') return source;
  if (source !== null && Date.now() - checkedAt < RECHECK_MS) return source;
  try {
    const { rows } = await getPool().query(`
      SELECT
        EXISTS (SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'building'
                  AND column_name = 'footprint_latitude') AS has_columns,
        COALESCE((SELECT has_table_privilege(to_regclass('public.building_location'), 'SELECT')
                  WHERE to_regclass('public.building_location') IS NOT NULL), false) AS has_table
    `);
    source = rows[0].has_columns ? 'columns' : rows[0].has_table ? 'table' : 'none';
  } catch (error) {
    source = 'none';
  }
  checkedAt = Date.now();
  return source;
}

// SQL fragments for the building map point. `alias` is the public.building alias.
async function locationSql(alias = 'b') {
  const from = await footprintSource();
  if (from === 'columns') {
    return {
      join: '',
      lat: `COALESCE(${alias}.footprint_latitude, ${alias}.latitude)`,
      lng: `COALESCE(${alias}.footprint_longitude, ${alias}.longitude)`,
    };
  }
  if (from === 'table') {
    return {
      join: `LEFT JOIN public.building_location loc ON loc.building_id = ${alias}.building_id`,
      lat: `COALESCE(loc.latitude, ${alias}.latitude)`,
      lng: `COALESCE(loc.longitude, ${alias}.longitude)`,
    };
  }
  return { join: '', lat: `${alias}.latitude`, lng: `${alias}.longitude` };
}

module.exports = { locationSql, footprintSource };
