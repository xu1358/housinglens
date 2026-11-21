const express = require('express');
const { getPool } = require('../db');
const params = require('./parameters');

const router = express.Router();

// TODO GET /persistent-violations — Q6: Unresolved Class B/C violations and later complaints

// Q7: Rank buildings within a zip by complaint and violation rates
// user can choose the zip, date range, and apartment count range
// we then rank the full set first then limit/offset are added for pagination
router.get('/zip/:zip/rankings', params.asyncHandler(async (req, res) => {
  const zip = params.zip(req.params.zip, true);
  const { startDate, endDate, minApartments, maxApartments, limit, offset } = params.filters(req.query);
  
  const result = await getPool().query(`
    WITH active_buildings AS (
      SELECT building_id, house_number, street_name, boro, zip, legal_class_a AS apartments
      FROM public.building
      WHERE zip = $1 AND legal_class_a BETWEEN $4 AND $5
        AND record_status = 'Active' AND lifecycle = 'Building'
    ), complaints AS (
      SELECT c.building_id, COUNT(DISTINCT c.complaint_id) AS complaints
      FROM public.complaint c
      JOIN active_buildings b ON b.building_id = c.building_id
      JOIN public.problem p ON p.complaint_id = c.complaint_id
      WHERE c.received_date BETWEEN $2::date AND $3::date
        AND p.problem_duplicate_flag <> 'Y'
      GROUP BY c.building_id
    ), violations AS (
      SELECT v.building_id,
             COUNT(*) FILTER (WHERE v.violation_class = 'B') AS class_b,
             COUNT(*) FILTER (WHERE v.violation_class = 'C') AS class_c
      FROM public.violation v
      JOIN active_buildings b ON b.building_id = v.building_id
      WHERE v.violation_class IN ('B', 'C')
        AND v.inspection_date BETWEEN $2::date AND $3::date
      GROUP BY v.building_id
    ), rates AS (
      SELECT b.*,
             COALESCE(cp.complaints, 0) AS complaints,
             100.0 * COALESCE(cp.complaints, 0) / b.apartments AS complaint_rate,
             COALESCE(vl.class_b, 0) AS class_b,
             COALESCE(vl.class_c, 0) AS class_c,
             100.0 * (COALESCE(vl.class_b, 0) + COALESCE(vl.class_c, 0)) / b.apartments AS bc_rate
      FROM active_buildings b
      LEFT JOIN complaints cp ON cp.building_id = b.building_id
      LEFT JOIN violations vl ON vl.building_id = b.building_id
    )
    SELECT RANK() OVER (ORDER BY complaint_rate DESC, bc_rate DESC) AS rank,
           building_id, house_number, street_name, boro, zip, apartments,
           complaints, complaint_rate::float8 AS complaints_per_100_apts,
           class_b, class_c, bc_rate::float8 AS bc_per_100_apts
    FROM rates
    ORDER BY complaint_rate DESC, bc_rate DESC, building_id
    LIMIT $6 OFFSET $7
  `, [zip, startDate, endDate, minApartments, maxApartments, limit, offset]);
  res.json(result.rows);
}));

// TODO GET /zip/:zip/benchmarks — Q10: ZIP peer percentiles

module.exports = router;
