const express = require('express');
const { getPool } = require('../db');
const params = require('./parameters');

const router = express.Router();

// Q6: Buildings with recurring violations and no closed 2023 Class B/C violations
router.get('/persistent-violations', params.asyncHandler(async (req, res) => {
  const borough = params.borough(req.query.borough);
  const zip = params.zip(req.query.zip);
  const { limit, offset } = params.pagination(req.query);
  const result = await getPool().query(`
    WITH v2023 AS (
      SELECT building_id, COUNT(*) AS bc_violations_2023
      FROM public.violation
      WHERE violation_class IN ('B', 'C')
        AND inspection_date >= DATE '2023-01-01'
        AND inspection_date < DATE '2024-01-01'
      GROUP BY building_id
      HAVING COUNT(*) >= 5
        AND COUNT(*) FILTER (WHERE violation_status = 'Close') = 0
    ), recent_complaints AS (
      SELECT c.building_id, COUNT(DISTINCT c.complaint_id) AS complaints_2025
      FROM public.complaint c
      JOIN v2023 v ON v.building_id = c.building_id
      JOIN public.problem p ON p.complaint_id = c.complaint_id
      WHERE c.received_date >= DATE '2025-01-01'
        AND c.received_date < DATE '2026-01-01'
        AND p.problem_duplicate_flag <> 'Y'
      GROUP BY c.building_id
    )
    SELECT b.building_id, b.house_number, b.street_name, b.boro, b.zip,
           v.bc_violations_2023, COALESCE(r.complaints_2025, 0) AS complaints_2025,
           COUNT(*) OVER () AS total_count
    FROM v2023 v
    JOIN public.building b ON b.building_id = v.building_id
    LEFT JOIN recent_complaints r ON r.building_id = v.building_id
    WHERE b.record_status = 'Active' AND b.lifecycle = 'Building'
      AND ($1::text IS NULL OR b.boro = $1)
      AND ($2::text IS NULL OR b.zip = $2)
    ORDER BY v.bc_violations_2023 DESC, complaints_2025 DESC, b.building_id
    LIMIT $3 OFFSET $4
  `, [borough, zip, limit, offset]);
  res.json(result.rows);
}));

// Q10: Rank rates against other active buildings in the selected zip.
// where all imported complaints and Class B/C violations contribute to the rates.
router.get('/zip/:zip/benchmarks', params.asyncHandler(async (req, res) => {
  const zip = params.zip(req.params.zip, true);
  const { limit, offset } = params.pagination(req.query);
  const result = await getPool().query(`
    WITH buildings AS (
      SELECT building_id, house_number, street_name, zip, legal_class_a AS apts
      FROM public.building
      WHERE zip = $1 AND legal_class_a > 0
        AND record_status = 'Active' AND lifecycle = 'Building'
    ), complaints AS (
      SELECT c.building_id, COUNT(DISTINCT c.complaint_id) AS n
      FROM public.complaint c
      JOIN buildings b ON b.building_id = c.building_id
      JOIN public.problem p ON p.complaint_id = c.complaint_id
      WHERE p.problem_duplicate_flag <> 'Y'
      GROUP BY c.building_id
    ), violations AS (
      SELECT v.building_id, COUNT(*) AS n
      FROM public.violation v
      JOIN buildings b ON b.building_id = v.building_id
      WHERE v.violation_class IN ('B', 'C')
      GROUP BY v.building_id
    ), rates AS (
      SELECT b.*,
             100.0 * COALESCE(c.n, 0) / b.apts AS complaint_rate,
             100.0 * COALESCE(v.n, 0) / b.apts AS bc_rate
      FROM buildings b
      LEFT JOIN complaints c ON c.building_id = b.building_id
      LEFT JOIN violations v ON v.building_id = b.building_id
    ), ranked AS (
      SELECT r.*,
             PERCENT_RANK() OVER (PARTITION BY zip ORDER BY complaint_rate) AS complaint_percentile,
             PERCENT_RANK() OVER (PARTITION BY zip ORDER BY bc_rate) AS bc_percentile
      FROM rates r
    )
    SELECT building_id, house_number, street_name, zip, apts,
           ROUND(complaint_rate, 2)::float8 AS complaint_rate,
           complaint_percentile,
           ROUND(bc_rate, 2)::float8 AS bc_rate,
           bc_percentile
    FROM ranked
    ORDER BY complaint_percentile DESC, building_id
    LIMIT $2 OFFSET $3
  `, [zip, limit, offset]);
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
           class_b, class_c, bc_rate::float8 AS bc_per_100_apts,
           COUNT(*) OVER () AS total_count
    FROM rates
    ORDER BY complaint_rate DESC, bc_rate DESC, building_id
    LIMIT $6 OFFSET $7
  `, [zip, startDate, endDate, minApartments, maxApartments, limit, offset]);
  res.json(result.rows);
}));



function isMonthStart(date) {
  return date.endsWith('-01');
}

function isMonthEnd(date) {
  const [year, month, day] = date.split('-').map(Number);
  return day === new Date(Date.UTC(year, month, 0)).getUTCDate();
}

// Q11: Monthly complaint and Class B/C violation trends for a borough and/or ZIP
// user picks the area, date range, and (optionally) which problem categories to count
// every month in the range is returned, with zeros for months that had no activity
router.get('/trends', params.asyncHandler(async (req, res) => {
  const borough = params.borough(req.query.borough);
  const zip = params.zip(req.query.zip);
  if (borough === null && zip === null) params.invalid('borough or zip is required');
  const startDate = params.date(req.query.start_date, 'start_date', '2023-01-01');
  const endDate = params.date(req.query.end_date, 'end_date', '2025-12-31');
  if (startDate > endDate) params.invalid('start_date must be on or before end_date');
  const categories = params.categories(req.query.categories);
  const useCache = categories === null && isMonthStart(startDate) && isMonthEnd(endDate);

  let result;
  if (useCache) {
    result = await getPool().query(`
      WITH area_totals AS (
        SELECT COALESCE(SUM(buildings), 0)::bigint AS buildings,
            COALESCE(SUM(apartments), 0)::bigint AS apartments
        FROM public.mv_q11_area_size
        WHERE ($1::text IS NULL OR boro = $1)
          AND ($2::text IS NULL OR zip = $2)
      ), months AS (
        SELECT generate_series(date_trunc('month', $3::date), date_trunc('month', $4::date),
            interval '1 month')::date AS month_start
      ), monthly AS (
        SELECT month_start,
            SUM(complaints)::bigint AS complaints,
            SUM(rated_complaints)::bigint AS rated_complaints,
            SUM(problems)::bigint AS problems,
            SUM(buildings_with_complaints)::bigint AS buildings_with_complaints,
            SUM(class_b)::bigint AS class_b,
            SUM(class_c)::bigint AS class_c
        FROM public.mv_q11_monthly
        WHERE ($1::text IS NULL OR boro = $1)
          AND ($2::text IS NULL OR zip = $2)
          AND month_start BETWEEN $3::date AND $4::date
        GROUP BY month_start
      )
      SELECT to_char(m.month_start, 'YYYY-MM') AS month,
          COALESCE(mo.complaints, 0) AS complaints,
          COALESCE(mo.problems, 0) AS problems,
          COALESCE(mo.buildings_with_complaints, 0) AS buildings_with_complaints,
          COALESCE(mo.class_b, 0) AS class_b,
          COALESCE(mo.class_c, 0) AS class_c,
          (100.0 * COALESCE(mo.rated_complaints, 0) / NULLIF(t.apartments, 0))::float8
            AS complaints_per_100_apts,
          t.buildings AS area_buildings,
          t.apartments AS area_apartments
      FROM months m
      CROSS JOIN area_totals t
      LEFT JOIN monthly mo ON mo.month_start = m.month_start
      ORDER BY m.month_start
    `, [borough, zip, startDate, endDate])
  } else { 
      result = await getPool().query(`
        WITH area AS (
          SELECT building_id, legal_class_a AS apartments
          FROM public.building
          WHERE record_status = 'Active' AND lifecycle = 'Building'
            AND ($1::text IS NULL OR boro = $1)
            AND ($2::text IS NULL OR zip = $2)
        ), area_totals AS (
          SELECT COUNT(*) AS buildings,
              COALESCE(SUM(apartments) FILTER (WHERE apartments > 0), 0) AS apartments
          FROM area
        ), months AS (
          SELECT generate_series(date_trunc('month', $3::date), date_trunc('month', $4::date),
              interval '1 month')::date AS month_start
        ), monthly_complaints AS (
          SELECT date_trunc('month', c.received_date)::date AS month_start,
              COUNT(DISTINCT c.complaint_id) AS complaints,
              COUNT(DISTINCT c.complaint_id) FILTER (WHERE a.apartments > 0) AS rated_complaints,
              COUNT(*) AS problems,
              COUNT(DISTINCT c.building_id) AS buildings_with_complaints
          FROM public.complaint c
          JOIN area a ON a.building_id = c.building_id
          JOIN public.problem p ON p.complaint_id = c.complaint_id
          WHERE c.received_date BETWEEN $3::date AND $4::date
            AND p.problem_duplicate_flag <> 'Y'
            AND ($5::text[] IS NULL OR p.major_category = ANY($5))
          GROUP BY 1
        ), monthly_violations AS (
          SELECT date_trunc('month', v.inspection_date)::date AS month_start,
              COUNT(*) FILTER (WHERE v.violation_class = 'B') AS class_b,
              COUNT(*) FILTER (WHERE v.violation_class = 'C') AS class_c
          FROM public.violation v
          JOIN area a ON a.building_id = v.building_id
          WHERE v.violation_class IN ('B', 'C')
            AND v.inspection_date BETWEEN $3::date AND $4::date
          GROUP BY 1
        )
        SELECT to_char(m.month_start, 'YYYY-MM') AS month,
            COALESCE(mc.complaints, 0) AS complaints,
            COALESCE(mc.problems, 0) AS problems,
            COALESCE(mc.buildings_with_complaints, 0) AS buildings_with_complaints,
            COALESCE(mv.class_b, 0) AS class_b,
            COALESCE(mv.class_c, 0) AS class_c,
            (100.0 * COALESCE(mc.rated_complaints, 0) / NULLIF(t.apartments, 0))::float8
              AS complaints_per_100_apts,
            t.buildings AS area_buildings,
            t.apartments AS area_apartments
        FROM months m
        CROSS JOIN area_totals t
        LEFT JOIN monthly_complaints mc ON mc.month_start = m.month_start
        LEFT JOIN monthly_violations mv ON mv.month_start = m.month_start
        ORDER BY m.month_start
      `, [borough, zip, startDate, endDate, categories])
  }
  res.json(result.rows);

}))
module.exports = router;
