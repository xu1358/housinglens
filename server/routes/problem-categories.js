const express = require('express');
const { getPool } = require('../db');
const params = require('./parameters');

const router = express.Router();

// Q9: Category filter
// Counts the number of problems for each combination of major and minor category
// Lists them from most to least common

router.get('/', params.asyncHandler(async (req, res) => {
  const result = await getPool().query(`
    SELECT major_category,
       minor_category,
       COUNT(*) AS num_problems
    FROM public.problem
    WHERE COALESCE(problem_duplicate_flag, 'N') <> 'Y'
    GROUP BY major_category, minor_category
    ORDER BY num_problems DESC;
  `);
  res.json(result.rows);
}));

module.exports = router;
