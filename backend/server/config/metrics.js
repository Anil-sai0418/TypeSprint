/**
 * Centralized Prometheus Metrics Configuration (prom-client)
 *
 * Uses a dedicated Registry and singleton initialization so metrics are
 * registered exactly once even across multiple imports or test runs.
 */

const client = require('prom-client');

const METRIC_PREFIX = 'typevex_';
const INSTRUMENTED_SYMBOL = Symbol('typevexSequelizeInstrumented');
const DB_ERROR_RECORDED_SYMBOL = Symbol('typevexDbErrorRecorded');

const register = new client.Registry();

// Collect default Node.js process, CPU, memory, heap, GC, and event loop lag metrics
client.collectDefaultMetrics({
  register,
  prefix: METRIC_PREFIX,
  eventLoopMonitoringPrecision: 10
});

// Explicit process uptime gauge
const processUptimeSeconds = new client.Gauge({
  name: `${METRIC_PREFIX}process_uptime_seconds`,
  help: 'Node.js process uptime in seconds',
  registers: [register],
  collect() {
    this.set(process.uptime());
  }
});

// HTTP Metrics
const httpRequestsTotal = new client.Counter({
  name: `${METRIC_PREFIX}http_requests_total`,
  help: 'Total number of HTTP requests processed',
  labelNames: ['method', 'route', 'status_code'],
  registers: [register]
});

const httpRequestDurationSeconds = new client.Histogram({
  name: `${METRIC_PREFIX}http_request_duration_seconds`,
  help: 'Duration of HTTP requests in seconds',
  labelNames: ['method', 'route'],
  buckets: [0.05, 0.1, 0.2, 0.5, 1, 2, 5],
  registers: [register]
});

const httpRequestsInProgress = new client.Gauge({
  name: `${METRIC_PREFIX}http_requests_in_progress`,
  help: 'Number of HTTP requests currently in progress',
  registers: [register]
});

// Database Metrics
const dbQueryDurationSeconds = new client.Histogram({
  name: `${METRIC_PREFIX}db_query_duration_seconds`,
  help: 'Duration of PostgreSQL/Sequelize queries in seconds',
  labelNames: ['operation'],
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
  registers: [register]
});

const dbConnectionErrorsTotal = new client.Counter({
  name: `${METRIC_PREFIX}db_connection_errors_total`,
  help: 'Total number of PostgreSQL database connection or pool errors',
  labelNames: ['type'],
  registers: [register]
});

const dbPoolConnections = new client.Gauge({
  name: `${METRIC_PREFIX}db_pool_connections`,
  help: 'Current Sequelize database connection pool counts by state',
  labelNames: ['state'],
  registers: [register]
});

const ALLOWED_DB_OPERATIONS = new Set([
  'SELECT',
  'INSERT',
  'UPDATE',
  'DELETE',
  'UPSERT',
  'BULKUPDATE',
  'BULKDELETE',
  'RAW'
]);

/**
 * Normalizes Sequelize query operation type into a low-cardinality label.
 * Never reads SQL strings, bindings, or parameters.
 */
function normalizeDbOperation(options) {
  const rawType = typeof options?.type === 'string' ? options.type.toUpperCase() : 'OTHER';
  if (ALLOWED_DB_OPERATIONS.has(rawType)) {
    return rawType;
  }
  return 'OTHER';
}

/**
 * Safely records a database connection error once per error instance.
 */
function recordDbConnectionError(err, type = 'connection') {
  try {
    if (err && typeof err === 'object') {
      if (err[DB_ERROR_RECORDED_SYMBOL]) {
        return;
      }
      err[DB_ERROR_RECORDED_SYMBOL] = true;
    }
    dbConnectionErrorsTotal.inc({ type: String(type || 'connection') });
  } catch (_) {
    // Metrics must never throw into application logic
  }
}

/**
 * Attaches lightweight, non-invasive monitoring hooks and pool collectors
 * to the existing Sequelize instance.
 */
function instrumentSequelize(sequelize) {
  if (!sequelize || sequelize[INSTRUMENTED_SYMBOL]) {
    return sequelize;
  }
  sequelize[INSTRUMENTED_SYMBOL] = true;

  const queryStartTimes = new WeakMap();

  if (typeof sequelize.addHook === 'function') {
    sequelize.addHook('beforeQuery', (options, query) => {
      try {
        if (query && typeof query === 'object') {
          queryStartTimes.set(query, process.hrtime.bigint());
        }
      } catch (_) {
        // Ignore metrics failure
      }
    });

    sequelize.addHook('afterQuery', (options, query) => {
      try {
        if (!query || typeof query !== 'object') return;
        const startNs = queryStartTimes.get(query);
        if (startNs === undefined) return;
        queryStartTimes.delete(query);

        const durationSeconds = Number(process.hrtime.bigint() - startNs) / 1e9;
        if (Number.isFinite(durationSeconds) && durationSeconds >= 0) {
          dbQueryDurationSeconds.observe(
            { operation: normalizeDbOperation(options) },
            durationSeconds
          );
        }
      } catch (_) {
        // Ignore metrics failure
      }
    });
  }

  // Wrap connectionManager.getConnection to count connection/pool acquisition errors
  const cm = sequelize.connectionManager;
  if (cm && typeof cm.getConnection === 'function') {
    const originalGetConnection = cm.getConnection.bind(cm);
    cm.getConnection = async function monitoredGetConnection(options) {
      try {
        return await originalGetConnection(options);
      } catch (err) {
        const msg = (err?.message || '').toLowerCase();
        const errorType =
          msg.includes('timeout') || msg.includes('acquire') || msg.includes('emaxconnsession') || msg.includes('max clients')
            ? 'pool_acquire'
            : 'connection';
        recordDbConnectionError(err, errorType);
        throw err;
      }
    };
  }

  // Register passive pool state collector once (never triggers DB queries)
  if (!dbPoolConnections._typevexPoolBound) {
    dbPoolConnections._typevexPoolBound = true;
    dbPoolConnections.collect = function collectPoolMetrics() {
      try {
        const pool = sequelize.connectionManager && sequelize.connectionManager.pool;
        if (!pool) return;
        this.set({ state: 'used' }, Number(pool.using) || 0);
        this.set({ state: 'idle' }, Number(pool.available) || 0);
        this.set({ state: 'waiting' }, Number(pool.waiting) || 0);
        this.set({ state: 'max' }, Number(pool.maxSize) || 0);
      } catch (_) {
        // Ignore pool inspection errors
      }
    };
  }

  return sequelize;
}

module.exports = {
  client,
  register,
  METRIC_PREFIX,
  metrics: {
    processUptimeSeconds,
    httpRequestsTotal,
    httpRequestDurationSeconds,
    httpRequestsInProgress,
    dbQueryDurationSeconds,
    dbConnectionErrorsTotal,
    dbPoolConnections
  },
  instrumentSequelize,
  recordDbConnectionError,
  normalizeDbOperation
};
