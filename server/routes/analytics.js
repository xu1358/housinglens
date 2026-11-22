const express = require('express');
const { getPool } = require('../db');
const params = require('./parameters');

const router = express.Router();

// TODO GET /persistent-violations — Q6: Unresolved Class B/C violations and later complaints
router.get('/persistent-violations', params.asyncHandler(async (req, res) => {
  const result = await getPool().query(`
      WITH v2023 AS (
      SELECT building_id, COUNT(*) AS bc_violations_2023
      FROM public.violation
      WHERE violation_class IN ('B','C') AND inspection_date >= '2023-01-01' AND inspection_date < '2024-01-01'
      GROUP BY building_id
      HAVING COUNT(*) >= 5 AND COUNT(*) FILTER (WHERE violation_status = 'Close') = 0
    ),
    recent_complaints AS (
      SELECT c.building_id, COUNT(DISTINCT c.complaint_id) AS complaints_2025
      FROM public.complaint c
      JOIN v2023 v ON v.building_id = c.building_id
          JOIN public.problem p ON p.complaint_id = c.complaint_id
      WHERE c.received_date >= '2025-01-01' AND c.received_date < '2026-01-01' AND p.problem_duplicate_flag <> 'Y'
      GROUP BY c.building_id
    )
    SELECT b.building_id, b.house_number, b.street_name, b.boro, b.zip, v.bc_violations_2023, COALESCE(r.complaints_2025, 0) AS complaints_2025
    FROM v2023 v
    JOIN public.building b ON b.building_id = v.building_id
      LEFT JOIN recent_complaints r  ON r.building_id = v.building_id
    WHERE b.record_status = 'Active' AND b.lifecycle = 'Building'
    ORDER BY v.bc_violations_2023 DESC, complaints_2025 DESC;
  `);
  res.json(result.rows);
}));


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
router.get('/zip/:zip/benchmarks', params.asyncHandler(async (req, res) => {
  const zip = params.zip(req.params.zip, true);
  const result = await getPool().query(`
    WITH buildings AS (
      SELECT building_id, house_number, street_name, zip, legal_class_a AS apts
      FROM public.building 
      WHERE legal_class_a > 0 AND record_status = 'Active' AND lifecycle = 'Building' AND zip = $1
    ),
    complaints AS (
      SELECT c.building_id, COUNT(DISTINCT c.complaint_id) AS n
      FROM public.complaint c
      JOIN buildings b ON b.building_id = c.building_id
      JOIN public.problem p ON p.complaint_id = c.complaint_id
      WHERE p.problem_duplicate_flag <> 'Y'
      GROUP BY c.building_id
    ),
    violations AS (
      SELECT v.building_id, COUNT(*) AS n
      FROM public.violation v
      JOIN buildings b ON b.building_id = v.building_id
      WHERE v.violation_class IN ('B','C')
      GROUP BY v.building_id
    ),
    ranked AS (
      SELECT b.building_id, b.house_number, b.street_name, b.zip, b.apts,
              ROUND(100.0 * COALESCE(c.n, 0) / b.apts, 2)::float8 AS complaint_rate,
              ROUND(100.0 * COALESCE(v.n, 0) / b.apts, 2)::float8 AS bc_rate,
              PERCENT_RANK() OVER (PARTITION BY b.zip ORDER BY 100.0 * COALESCE(c.n, 0) / b.apts) AS complaint_percentile,
              PERCENT_RANK() OVER (PARTITION BY b.zip ORDER BY 100.0 * COALESCE(v.n, 0) / b.apts) AS bc_percentile
      FROM buildings b
      LEFT JOIN complaints c ON c.building_id = b.building_id
      LEFT JOIN violations v ON v.building_id = b.building_id
    )
    SELECT building_id, house_number, street_name, zip, apts,
          complaint_rate, complaint_percentile, bc_rate, bc_percentile
    FROM ranked
    ORDER BY complaint_percentile DESC, bc_percentile DESC;
  `, [zip]);
  res.json(result.rows);
}));

module.exports = router;
