/**
 * Monitoring & Health Check Routes
 *
 * Exposes:
 * - GET /metrics       (Prometheus exposition format, protected by METRICS_TOKEN)
 * - GET /health/live   (Process liveness probe, independent of DB)
 * - GET /health/ready  (Readiness probe, verifies PostgreSQL connectivity)
 */

const express = require('express');
const { register, recordDbConnectionError } = require('../config/metrics');
const metricsAuthMiddleware = require('../middleware/metricsAuth.middleware');
const sequelize = require('../config/database');
const logger = require('../utils/logger');

const router = express.Router();

const parsedTimeout = parseInt(process.env.HEALTH_CHECK_TIMEOUT_MS, 10);
const READINESS_TIMEOUT_MS = Number.isFinite(parsedTimeout) && parsedTimeout > 0 ? parsedTimeout : 5000;

function checkDatabaseConnectivity(timeoutMs = READINESS_TIMEOUT_MS) {
  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const timeoutErr = new Error('Database readiness check timed out');
      timeoutErr.code = 'READINESS_TIMEOUT';
      reject(timeoutErr);
    }, timeoutMs);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }
  });

  const authPromise = Promise.resolve().then(() => sequelize.authenticate());

  return Promise.race([authPromise, timeoutPromise]).finally(() => {
    clearTimeout(timer);
  });
}

// GET /metrics - Protected Prometheus scrape endpoint
router.get('/metrics', metricsAuthMiddleware, async (req, res) => {
  try {
    const metricsPayload = await register.metrics();
    res.setHeader('Content-Type', register.contentType);
    return res.status(200).end(metricsPayload);
  } catch (err) {
    logger.error('Failed to collect Prometheus metrics', {
      category: 'MONITORING',
      requestId: req.id,
      errorName: err?.name
    });
    return res.status(500).json({
      success: false,
      message: 'Failed to collect metrics'
    });
  }
});

// GET /health/live - Liveness probe (no database dependency)
router.get('/health/live', (req, res) => {
  return res.status(200).json({
    status: 'alive',
    uptimeSeconds: Math.floor(process.uptime()),
    timestamp: new Date().toISOString()
  });
});

// GET /health/ready - Readiness probe (verifies essential dependencies)
router.get('/health/ready', async (req, res) => {
  try {
    await checkDatabaseConnectivity();
    return res.status(200).json({
      status: 'ready',
      checks: {
        database: 'up'
      },
      timestamp: new Date().toISOString()
    });
  } catch (err) {
    const errType = err?.code === 'READINESS_TIMEOUT' ? 'readiness_timeout' : 'readiness_check';
    recordDbConnectionError(err, errType);

    logger.warn('Readiness check failed: database unavailable', {
      category: 'MONITORING',
      requestId: req.id,
      errorName: err?.name || 'Error',
      errorCode: err?.code || 'DB_UNAVAILABLE'
    });

    return res.status(503).json({
      status: 'not_ready',
      checks: {
        database: 'down'
      },
      timestamp: new Date().toISOString()
    });
  }
});

module.exports = router;
module.exports.checkDatabaseConnectivity = checkDatabaseConnectivity;
