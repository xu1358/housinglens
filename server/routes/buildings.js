const express = require('express');
const { getPool } = require('../db');
const params = require('./parameters');
const { locationSql } = require('../locations');

const router = express.Router();

// Q1: Search for active buildings.
// user can filter by borough, zip, address, and an optional map bounding box
// we added limit and offset so that we dont return too many results at once
router.get('/', params.asyncHandler(async (req, res) => {
  const borough = params.borough(req.query.borough);
  const zip = params.zip(req.query.zip);
  const address = params.text(req.query.address, 'address', null);
  const box = params.boundingBox(req.query);
  const { limit, offset } = params.pagination(req.query);
  // map point: inside the building footprint when one is loaded (server/locations.js)
  const loc = await locationSql('b');
  const result = await getPool().query(`
    SELECT b.building_id, b.house_number, b.street_name, b.boro, b.zip,
           b.legal_class_a AS apartments, ${loc.lat} AS latitude, ${loc.lng} AS longitude
    FROM public.building b
    ${loc.join}
    WHERE b.record_status = 'Active' AND b.lifecycle = 'Building'
      AND ($1::text IS NULL OR b.boro = $1)
      AND ($2::text IS NULL OR b.zip = $2)
      AND ($3::text IS NULL OR strpos(
        lower(concat_ws(' ', b.house_number, b.street_name)), lower($3)
      ) > 0)
      AND ($6::float8 IS NULL OR (${loc.lat} BETWEEN $6 AND $7 AND ${loc.lng} BETWEEN $8 AND $9))
    ORDER BY b.boro, b.street_name, b.house_number, b.building_id
    LIMIT $4 OFFSET $5
  `, [borough, zip, address, limit, offset,
      box?.minLat ?? null, box?.maxLat ?? null, box?.minLng ?? null, box?.maxLng ?? null]);
  res.json(result.rows);
}));

// Q8: Find buildings that stay below selected complaint rate limits
// and have no open Class C violations.
// zip, date range, apartment range, and rate limits can all be changed by the user
// Open Class C violations still disqualify a building regardless of date
router.get('/shortlist', params.asyncHandler(async (req, res) => {
  const zip = params.zip(req.query.zip, true);
  const { startDate, endDate, minApartments, maxApartments, limit, offset } = params.filters(req.query);
  const heatMax = params.number(req.query.heat_max, 'heat_max', 5, 0, 1e9, false);
  const plumbingMax = params.number(req.query.plumbing_max, 'plumbing_max', 3, 0, 1e9, false);
  const safetyMax = params.number(req.query.safety_max, 'safety_max', 6, 0, 1e9, false);
  
  const result = await getPool().query(`
    WITH candidates AS (
      SELECT building_id, house_number, street_name, boro, zip, legal_class_a AS apartments
      FROM public.building
      WHERE zip = $1 AND legal_class_a BETWEEN $4 AND $5
        AND record_status = 'Active' AND lifecycle = 'Building'
    ), category_limits AS (
      SELECT * FROM (VALUES
        ('HEAT/HOT WATER', $6::numeric),
        ('PLUMBING', $7::numeric),
        ('SAFETY', $8::numeric)
      ) AS limits(major_category, max_rate)
    ), category_counts AS (
      SELECT c.building_id, p.major_category,
             COUNT(DISTINCT c.complaint_id) AS complaints, cl.max_rate
      FROM public.complaint c
      JOIN candidates b ON b.building_id = c.building_id
      JOIN public.problem p ON p.complaint_id = c.complaint_id
      JOIN category_limits cl ON cl.major_category = p.major_category
      WHERE p.problem_duplicate_flag <> 'Y'
        AND p.major_category IN ('HEAT/HOT WATER', 'PLUMBING', 'SAFETY')
        AND c.received_date BETWEEN $2::date AND $3::date
      GROUP BY c.building_id, p.major_category, cl.max_rate
    )
    SELECT b.building_id, b.house_number, b.street_name, b.boro, b.zip, b.apartments,
           COALESCE(SUM(cc.complaints), 0)::text AS complaints_in_selected_categories,
           (100.0 * COALESCE(SUM(cc.complaints) FILTER (
             WHERE cc.major_category = 'HEAT/HOT WATER'), 0) / b.apartments)::float8 AS heat_per_100_apts,
           (100.0 * COALESCE(SUM(cc.complaints) FILTER (
             WHERE cc.major_category = 'PLUMBING'), 0) / b.apartments)::float8 AS plumbing_per_100_apts,
           (100.0 * COALESCE(SUM(cc.complaints) FILTER (
             WHERE cc.major_category = 'SAFETY'), 0) / b.apartments)::float8 AS safety_per_100_apts
    FROM candidates b
    LEFT JOIN category_counts cc ON cc.building_id = b.building_id
    WHERE NOT EXISTS (
      SELECT 1 FROM category_counts cc2
      WHERE cc2.building_id = b.building_id
        AND 100.0 * cc2.complaints / b.apartments > cc2.max_rate
    ) AND NOT EXISTS (
      SELECT 1 FROM public.violation v
      WHERE v.building_id = b.building_id
        AND v.violation_class = 'C' AND v.violation_status = 'Open'
    )
    GROUP BY b.building_id, b.house_number, b.street_name, b.boro, b.zip, b.apartments
    ORDER BY COALESCE(SUM(cc.complaints), 0), b.building_id
    LIMIT $9 OFFSET $10
  `, [zip, startDate, endDate, minApartments, maxApartments, heatMax, plumbingMax, safetyMax, limit, offset]);
  res.json(result.rows);
}));

// Q2: Get the profile for one building
// query returns the building information along with its total violations
// and how many of those violations are still open.
router.get('/:buildingId', params.asyncHandler(async (req, res) => {
  const buildingId = params.buildingId(req.params.buildingId);
  const loc = await locationSql('b');
  const result = await getPool().query(`
    SELECT b.building_id, b.house_number, b.street_name, b.boro, b.zip,
           b.legal_class_a AS apartments, b.record_status, b.lifecycle,
           ${loc.lat} AS latitude, ${loc.lng} AS longitude,
           (SELECT COUNT(*) FROM public.violation v WHERE v.building_id = b.building_id) AS total_violations,
           (SELECT COUNT(*) FROM public.violation v
             WHERE v.building_id = b.building_id AND v.violation_status = 'Open') AS open_violations
    FROM public.building b
    ${loc.join}
    WHERE b.building_id = $1
  `, [buildingId]);
  if (!result.rows.length) {
    return res.status(404).json({ error: 'Building not found' });
  }
  res.json(result.rows[0]);
}));

// Q3: Complaint history with one row per non-duplicate problem.
// Dates are inclusive. IDs break date ties so pagination has a stable order.
router.get('/:buildingId/complaints', params.asyncHandler(async (req, res) => {
  const buildingId = params.buildingId(req.params.buildingId);
  const { startDate, endDate } = params.dateRange(req.query);
  const { limit, offset } = params.pagination(req.query);

  const result = await getPool().query(`
    SELECT c.complaint_id,
           to_char(c.received_date, 'YYYY-MM-DD') AS received_date,
           c.complaint_status, p.problem_id,
           p.major_category, p.minor_category,
           p.problem_status, p.status_description
    FROM public.complaint c
    JOIN public.problem p ON p.complaint_id = c.complaint_id
    WHERE c.building_id = $1::bigint
      AND c.received_date BETWEEN $2::date AND $3::date
      AND p.problem_duplicate_flag = 'N'
    ORDER BY c.received_date DESC, c.complaint_id DESC, p.problem_id DESC
    LIMIT $4 OFFSET $5
  `, [buildingId, startDate, endDate, limit, offset]);

  res.json(result.rows);
}));

// Q4: Monthly complaint counts
router.get('/:buildingId/complaints/monthly', params.asyncHandler(async (req, res) => {
  const buildingId = params.buildingId(req.params.buildingId);

  // check the building even exists for a more descriptive error code instead of a bunch of 0s for complaint count
  const exists = await getPool().query(
    'SELECT 1 FROM public.building WHERE building_id = $1', [buildingId]);
  if (exists.rowCount === 0) {
    return res.status(404).json({ error: 'Building not found' });
  }
  const {startDate, endDate} = params.filters(req.query);
  const result = await getPool().query(`
    SELECT to_char(received_date, 'YYYY-MM') AS month,
            COUNT(*) FILTER (WHERE building_id = $1) AS monthly_complaints
    FROM public.complaint
    WHERE received_date >= $2::date AND received_date <= $3::date
    GROUP BY month
    ORDER BY month
  `, [buildingId, startDate, endDate]);
  res.json(result.rows);
}))

// TODO GET /:buildingId/complaints/by-category — Q5: Complaint and problem counts by category

router.get('/:buildingId/complaints/by-category', params.asyncHandler(async (req, res) => {
  const buildingId = params.buildingId(req.params.buildingId);
  // check the building even exists for a more descriptive error code instead of a bunch of 0s
  const exists = await getPool().query(
    'SELECT 1 FROM public.building WHERE building_id = $1', [buildingId]);
  if (exists.rowCount === 0) {
    return res.status(404).json({ error: 'Building not found' });
  }

  const result = await getPool().query(`
    SELECT p.major_category, COUNT(DISTINCT c.complaint_id) AS complaints, 
            COUNT(*) AS problems, 
            to_char(MAX(c.received_date), 'YYYY-MM-DD') AS most_recent
    FROM public.complaint c
    JOIN public.problem p ON c.complaint_id = p.complaint_id
    WHERE c.building_id = $1
      AND p.problem_duplicate_flag <> 'Y'
    GROUP BY p.major_category
    ORDER BY complaints DESC;
    `, [buildingId]);
  res.json(result.rows);
}));


// Violation history for one building (Milestone 2 feature: filter by severity class and status)
// every imported violation is eligible, including older records kept because they were open
router.get('/:buildingId/violations', params.asyncHandler(async (req, res) => {
  const buildingId = params.buildingId(req.params.buildingId);
  const classes = params.violationClasses(req.query.class);
  const status = params.violationStatus(req.query.status);
  const { limit, offset } = params.pagination(req.query);

  const exists = await getPool().query(
    'SELECT 1 FROM public.building WHERE building_id = $1', [buildingId]);
  if (exists.rowCount === 0) {
    return res.status(404).json({ error: 'Building not found' });
  }

  const result = await getPool().query(`
    SELECT violation_id, violation_class,
           to_char(inspection_date, 'YYYY-MM-DD') AS inspection_date,
           nov_description, current_status,
           to_char(current_status_date, 'YYYY-MM-DD') AS current_status_date,
           violation_status,
           COUNT(*) OVER () AS total_count
    FROM public.violation
    WHERE building_id = $1
      AND ($2::text[] IS NULL OR violation_class = ANY($2))
      AND ($3::text IS NULL OR violation_status = $3)
    ORDER BY inspection_date DESC NULLS LAST, violation_id DESC
    LIMIT $4 OFFSET $5
  `, [buildingId, classes, status, limit, offset]);
  res.json(result.rows);
}));

// Q12: Benchmark one building against similar-size buildings in its ZIP
// user picks how close in size peers must be (tolerance) and the date range
// returns the building's rates, its percentile among peers, and the peer medians
router.get('/:buildingId/peers', params.asyncHandler(async (req, res) => {
  const buildingId = params.buildingId(req.params.buildingId);
  const tolerance = params.number(req.query.tolerance, 'tolerance', 0.25, 0, 1, false);
  const startDate = params.date(req.query.start_date, 'start_date', '2023-01-01');
  const endDate = params.date(req.query.end_date, 'end_date', '2025-12-31');
  if (startDate > endDate) params.invalid('start_date must be on or before end_date');

  const result = await getPool().query(`
    WITH target AS (
      SELECT building_id, house_number, street_name, boro, zip, legal_class_a AS apartments,
             GREATEST(FLOOR(legal_class_a * (1 - $2::numeric)), 1)::int AS min_apartments,
             CEIL(legal_class_a * (1 + $2::numeric))::int AS max_apartments
      FROM public.building
      WHERE building_id = $1 AND legal_class_a > 0
    ), peer_group AS (
      SELECT b.building_id, b.legal_class_a AS apartments
      FROM public.building b
      JOIN target t ON b.zip = t.zip
      WHERE b.record_status = 'Active' AND b.lifecycle = 'Building'
        AND b.legal_class_a BETWEEN t.min_apartments AND t.max_apartments
        AND b.building_id <> t.building_id
      UNION ALL
      SELECT building_id, apartments FROM target
    ), complaints AS (
      SELECT c.building_id, COUNT(DISTINCT c.complaint_id) AS n
      FROM public.complaint c
      JOIN peer_group g ON g.building_id = c.building_id
      WHERE c.received_date BETWEEN $3::date AND $4::date
        AND EXISTS (
          SELECT 1 FROM public.problem p 
          WHERE p.complaint_id = c.complaint_id
            AND p.problem_duplicate_flag <> 'Y'
        )
      GROUP BY c.building_id
    ), violations AS (
      SELECT v.building_id, COUNT(*) AS n
      FROM public.violation v
      JOIN peer_group g ON g.building_id = v.building_id
      WHERE v.violation_class IN ('B', 'C')
        AND v.inspection_date BETWEEN $3::date AND $4::date
      GROUP BY v.building_id
    ), rates AS (
      SELECT g.building_id,
             COALESCE(c.n, 0) AS complaints,
             COALESCE(v.n, 0) AS bc_violations,
             100.0 * COALESCE(c.n, 0) / g.apartments AS complaint_rate,
             100.0 * COALESCE(v.n, 0) / g.apartments AS bc_rate
      FROM peer_group g
      LEFT JOIN complaints c ON c.building_id = g.building_id
      LEFT JOIN violations v ON v.building_id = g.building_id
    ), ranked AS (
      SELECT r.*,
             PERCENT_RANK() OVER (ORDER BY complaint_rate) AS complaint_percentile,
             PERCENT_RANK() OVER (ORDER BY bc_rate) AS bc_percentile
      FROM rates r
    ), peer_stats AS (
      SELECT COUNT(*) AS peer_count,
             percentile_cont(0.5) WITHIN GROUP (ORDER BY complaint_rate) AS median_complaint_rate,
             percentile_cont(0.5) WITHIN GROUP (ORDER BY bc_rate) AS median_bc_rate
      FROM rates
      WHERE building_id <> $1
    )
    SELECT t.building_id, t.house_number, t.street_name, t.boro, t.zip, t.apartments,
           t.min_apartments AS peer_min_apartments, t.max_apartments AS peer_max_apartments,
           s.peer_count,
           r.complaints, r.complaint_rate::float8 AS complaints_per_100_apts,
           r.complaint_percentile AS complaint_percentile,
           s.median_complaint_rate AS peer_median_complaints_per_100_apts,
           r.bc_violations, r.bc_rate::float8 AS bc_per_100_apts,
           r.bc_percentile AS bc_percentile,
           s.median_bc_rate AS peer_median_bc_per_100_apts
    FROM target t
    JOIN ranked r ON r.building_id = t.building_id
    CROSS JOIN peer_stats s
  `, [buildingId, tolerance, startDate, endDate]);
  if (!result.rows.length) {
    return res.status(404).json({ error: 'Building not found or has no apartment count' });
  }
  res.json(result.rows[0]);
}));

module.exports = router;
