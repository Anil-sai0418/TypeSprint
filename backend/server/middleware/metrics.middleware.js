/**
 * Express HTTP Monitoring Middleware
 *
 * Tracks HTTP request count, duration histogram, and active in-progress gauge
 * using normalized Express route patterns to avoid high-cardinality labels.
 */

const { metrics } = require('../config/metrics');

/**
 * Checks whether the request targets the Prometheus scrape endpoint itself.
 */
function isMetricsPath(req) {
  const rawUrl = req.originalUrl || req.url || '';
  const pathname = rawUrl.split('?')[0];
  return pathname === '/metrics' || pathname === '/metrics/';
}

/**
 * Resolves a low-cardinality normalized route label from Express req.
 * Never returns raw URLs with IDs, emails, or query parameters.
 */
function getNormalizedRoute(req, res) {
  if (req.route && req.route.path) {
    const baseUrl = req.baseUrl || '';
    const routePath = Array.isArray(req.route.path)
      ? req.route.path.join('|')
      : String(req.route.path);

    if (routePath === '/' && baseUrl) {
      return baseUrl;
    }

    const combined = `${baseUrl}${routePath}`;
    if (combined.length > 1 && combined.endsWith('/')) {
      return combined.slice(0, -1);
    }
    return combined || '/';
  }

  if (res.statusCode === 404) {
    return 'unmatched';
  }

  return 'middleware';
}

/**
 * Express middleware that instruments HTTP requests safely across normal
 * responses, error responses, and aborted client connections.
 */
function metricsMiddleware(req, res, next) {
  if (isMetricsPath(req)) {
    return next();
  }

  const startTime = process.hrtime.bigint();
  let finalized = false;
  let didIncrement = false;

  try {
    metrics.httpRequestsInProgress.inc();
    didIncrement = true;
  } catch (_) {
    // Metrics must not crash request handling
  }

  function finalize(isAborted) {
    if (finalized) return;
    finalized = true;

    res.removeListener('finish', onFinish);
    res.removeListener('close', onClose);

    try {
      if (didIncrement) {
        metrics.httpRequestsInProgress.dec();
      }

      const durationSeconds = Number(process.hrtime.bigint() - startTime) / 1e9;
      const method = (req.method || 'UNKNOWN').toUpperCase();
      const route = getNormalizedRoute(req, res);
      const statusCode = isAborted && !res.writableEnded
        ? '499'
        : String(res.statusCode || 500);

      if (Number.isFinite(durationSeconds) && durationSeconds >= 0) {
        metrics.httpRequestDurationSeconds.observe({ method, route }, durationSeconds);
      }
      metrics.httpRequestsTotal.inc({ method, route, status_code: statusCode });
    } catch (_) {
      // Never allow metrics recording errors to surface as unhandled exceptions
    }
  }

  function onFinish() {
    finalize(false);
  }

  function onClose() {
    // 'close' fires after 'finish' on normal requests; only treat as aborted if response didn't finish
    finalize(!res.writableEnded);
  }

  res.on('finish', onFinish);
  res.on('close', onClose);

  return next();
}

module.exports = metricsMiddleware;
module.exports.getNormalizedRoute = getNormalizedRoute;
module.exports.isMetricsPath = isMetricsPath;
