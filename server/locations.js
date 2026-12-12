const { getPool } = require('./db');

// public.building_location (sql/building_location.sql) holds a point inside each
// building's footprint. Until it is created and loaded, routes keep using the
// street-centerline coordinates on public.building. Availability is re-checked
// every few minutes so loading the table takes effect without a restart.
const RECHECK_MS = 5 * 60 * 1000;
let available = null;
let checkedAt = 0;

async function hasBuildingLocations() {
  if (available === true) return true;
  if (Date.now() - checkedAt < RECHECK_MS && available !== null) return available;
  try {
    const result = await getPool().query(
      "SELECT has_table_privilege(to_regclass('public.building_location'), 'SELECT') AS ok "
      + "WHERE to_regclass('public.building_location') IS NOT NULL",
    );
    available = result.rows[0]?.ok === true;
  } catch (error) {
    available = false;
  }
  checkedAt = Date.now();
  return available;
}

// SQL fragments for the building map point. `alias` is the public.building alias.
async function locationSql(alias = 'b') {
  if (await hasBuildingLocations()) {
    return {
      join: `LEFT JOIN public.building_location loc ON loc.building_id = ${alias}.building_id`,
      lat: `COALESCE(loc.latitude, ${alias}.latitude)`,
      lng: `COALESCE(loc.longitude, ${alias}.longitude)`,
    };
  }
  return { join: '', lat: `${alias}.latitude`, lng: `${alias}.longitude` };
}

module.exports = { locationSql, hasBuildingLocations };
