/**
 * Bearer Token Authentication Middleware for Prometheus /metrics Endpoint
 *
 * Uses dedicated METRICS_TOKEN environment variable (separate from user JWT auth)
 * with constant-time comparison and never logs tokens or Authorization headers.
 */

const crypto = require('crypto');
const logger = require('../utils/logger');

let missingTokenWarned = false;

function constantTimeEquals(a, b) {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function metricsAuthMiddleware(req, res, next) {
  const configuredToken = process.env.METRICS_TOKEN;

  if (!configuredToken || !configuredToken.trim()) {
    if (!missingTokenWarned) {
      missingTokenWarned = true;
      logger.warn('METRICS_TOKEN is not configured; /metrics endpoint is disabled for safety', {
        category: 'MONITORING',
        environment: process.env.NODE_ENV || 'development'
      });
    }
    return res.status(503).json({
      success: false,
      message: 'Metrics endpoint is not configured'
    });
  }

  const authHeader = req.headers.authorization;
  if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
    logger.warn('Unauthorized /metrics access attempt', {
      category: 'MONITORING',
      requestId: req.id,
      ip: req.ip,
      reason: 'Missing or invalid Bearer Authorization header'
    });
    return res.status(401).json({
      success: false,
      message: 'Unauthorized'
    });
  }

  const providedToken = authHeader.slice(7);
  if (!providedToken || !constantTimeEquals(providedToken, configuredToken.trim())) {
    logger.warn('Unauthorized /metrics access attempt', {
      category: 'MONITORING',
      requestId: req.id,
      ip: req.ip,
      reason: 'Invalid metrics token'
    });
    return res.status(401).json({
      success: false,
      message: 'Unauthorized'
    });
  }

  return next();
}

module.exports = metricsAuthMiddleware;
