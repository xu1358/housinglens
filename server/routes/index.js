const express = require('express');
const buildingRoutes = require('./buildings');
const analyticsRoutes = require('./analytics');
const problemCategoryRoutes = require('./problem-categories');

const router = express.Router();

router.get('/health', (_req, res) => res.json({ status: 'ok' }));
router.use('/buildings', buildingRoutes);
router.use('/analytics', analyticsRoutes);
router.use('/problem-categories', problemCategoryRoutes);
router.use((_req, res) => res.status(404).json({ error: 'API route not found' }));
router.use((error, _req, res, _next) => {
  if (error.status === 400) {
    return res.status(400).json({ error: error.message });
  }
  console.error('API request failed', error);
  res.status(500).json({ error: 'Could not retrieve data' });
});

module.exports = router;
