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

module.exports = router;
