const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');

process.env.NODE_ENV = 'test';
process.env.METRICS_TOKEN = 'test-metrics-secret-token-12345';

const app = require('../server');
const sequelize = require('../config/database');
const { register, metrics, instrumentSequelize } = require('../config/metrics');
const metricsMiddleware = require('../middleware/metrics.middleware');
const { checkDatabaseConnectivity } = require('../routes/monitoring');

let server;
let baseUrl;
let originalAuthenticate;

async function request(path, options = {}) {
  const url = `${baseUrl}${path}`;
  const res = await fetch(url, options);
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch (_) {
    // Non-JSON response (e.g., Prometheus text format)
  }
  return { status: res.status, headers: res.headers, text, json };
}

describe('TypeVex Prometheus Monitoring & Health Endpoints', () => {
  before(async () => {
    originalAuthenticate = sequelize.authenticate.bind(sequelize);
    // Stub authenticate by default so tests run deterministically without a live DB
    sequelize.authenticate = async () => {};

    await new Promise((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const address = server.address();
        baseUrl = `http://127.0.0.1:${address.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    sequelize.authenticate = originalAuthenticate;
    await new Promise((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  beforeEach(() => {
    process.env.METRICS_TOKEN = 'test-metrics-secret-token-12345';
    sequelize.authenticate = async () => {};
    register.resetMetrics();
  });

  it('1. Collects default Node.js metrics with typevex_ prefix', async () => {
    const metricsText = await register.metrics();
    assert.match(metricsText, /typevex_process_cpu_/);
    assert.match(metricsText, /typevex_nodejs_heap_size_total_bytes/);
    assert.match(metricsText, /typevex_nodejs_heap_size_used_bytes/);
    assert.match(metricsText, /typevex_nodejs_eventloop_lag_seconds/);
    assert.match(metricsText, /typevex_process_start_time_seconds/);
    assert.match(metricsText, /typevex_process_uptime_seconds/);
  });

  it('2. Tracks HTTP request counter with normalized routes and handles unmatched routes safely', async () => {
    const rootRes = await request('/');
    assert.equal(rootRes.status, 200);

    const randomTextRes = await request('/random-text?wordLimit=5');
    assert.equal(randomTextRes.status, 200);

    const notFoundRes = await request('/does-not-exist/12345?secret=abc');
    assert.equal(notFoundRes.status, 404);

    // Parameterized route without DB dependency: verify middleware normalizes Express route pattern
    const isolatedApp = express();
    isolatedApp.use(metricsMiddleware);
    isolatedApp.get('/users/:id/scores', (req, res) => res.status(200).json({ ok: true }));
    const isolatedServer = await new Promise((resolve) => {
      const s = isolatedApp.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const port = isolatedServer.address().port;
      await fetch(`http://127.0.0.1:${port}/users/user@example.com/scores?token=secret`);
    } finally {
      await new Promise((resolve) => isolatedServer.close(resolve));
    }

    const metricsText = await register.metrics();
    assert.match(metricsText, /typevex_http_requests_total\{method="GET",route="\/",status_code="200"\}\s+1/);
    assert.match(metricsText, /typevex_http_requests_total\{method="GET",route="\/random-text",status_code="200"\}\s+1/);
    assert.match(metricsText, /typevex_http_requests_total\{method="GET",route="unmatched",status_code="404"\}\s+1/);
    assert.match(metricsText, /typevex_http_requests_total\{method="GET",route="\/users\/:id\/scores",status_code="200"\}\s+1/);
    assert.equal(metricsText.includes('user@example.com'), false);
    assert.equal(metricsText.includes('secret=abc'), false);
    assert.equal(metricsText.includes('does-not-exist'), false);
  });

  it('3. Records HTTP request duration histogram with configured buckets', async () => {
    await request('/random-text?wordLimit=3');
    const metricsText = await register.metrics();

    assert.match(metricsText, /typevex_http_request_duration_seconds_bucket\{le="0\.05",method="GET",route="\/random-text"\}/);
    assert.match(metricsText, /typevex_http_request_duration_seconds_bucket\{le="0\.1",method="GET",route="\/random-text"\}/);
    assert.match(metricsText, /typevex_http_request_duration_seconds_bucket\{le="0\.2",method="GET",route="\/random-text"\}/);
    assert.match(metricsText, /typevex_http_request_duration_seconds_bucket\{le="0\.5",method="GET",route="\/random-text"\}/);
    assert.match(metricsText, /typevex_http_request_duration_seconds_bucket\{le="1",method="GET",route="\/random-text"\}/);
    assert.match(metricsText, /typevex_http_request_duration_seconds_bucket\{le="2",method="GET",route="\/random-text"\}/);
    assert.match(metricsText, /typevex_http_request_duration_seconds_bucket\{le="5",method="GET",route="\/random-text"\}/);
    assert.match(metricsText, /typevex_http_request_duration_seconds_count\{method="GET",route="\/random-text"\}\s+1/);
  });

  it('4. Tracks in-progress HTTP requests gauge and returns to 0 after completion', async () => {
    const isolatedApp = express();
    isolatedApp.use(metricsMiddleware);

    let inFlightObserved = null;
    isolatedApp.get('/slow-check', async (req, res) => {
      const current = await metrics.httpRequestsInProgress.get();
      inFlightObserved = current.values[0]?.value;
      res.status(200).json({ ok: true });
    });

    const isolatedServer = await new Promise((resolve) => {
      const s = isolatedApp.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const port = isolatedServer.address().port;
      const res = await fetch(`http://127.0.0.1:${port}/slow-check`);
      assert.equal(res.status, 200);
      assert.equal(inFlightObserved, 1);

      const after = await metrics.httpRequestsInProgress.get();
      assert.equal(after.values[0]?.value, 0);
    } finally {
      await new Promise((resolve) => isolatedServer.close(resolve));
    }
  });

  it('5. Exposes /metrics in Prometheus exposition format with correct Content-Type', async () => {
    const res = await request('/metrics', {
      headers: { Authorization: `Bearer ${process.env.METRICS_TOKEN}` }
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), register.contentType);
    assert.match(res.text, /^# HELP typevex_/m);
    assert.match(res.text, /^# TYPE typevex_/m);
  });

  it('6. Rejects unauthorized access to /metrics and fails safely when METRICS_TOKEN is missing', async () => {
    // Missing Authorization header
    const noAuth = await request('/metrics');
    assert.equal(noAuth.status, 401);
    assert.equal(noAuth.json.success, false);

    // Invalid Bearer token
    const badAuth = await request('/metrics', {
      headers: { Authorization: 'Bearer wrong-token' }
    });
    assert.equal(badAuth.status, 401);
    assert.equal(badAuth.text.includes(process.env.METRICS_TOKEN), false);

    // Non-Bearer auth scheme
    const basicAuth = await request('/metrics', {
      headers: { Authorization: 'Basic dXNlcjpwYXNz' }
    });
    assert.equal(basicAuth.status, 401);

    // Missing METRICS_TOKEN in environment
    delete process.env.METRICS_TOKEN;
    const unconfigured = await request('/metrics', {
      headers: { Authorization: 'Bearer anything' }
    });
    assert.equal(unconfigured.status, 503);
    assert.equal(unconfigured.text.includes('typevex_http_requests_total'), false);
  });

  it('7. Allows authorized access to /metrics with valid Bearer METRICS_TOKEN', async () => {
    await request('/');
    const res = await request('/metrics', {
      headers: { Authorization: `Bearer ${process.env.METRICS_TOKEN}` }
    });
    assert.equal(res.status, 200);
    assert.match(res.text, /typevex_http_requests_total\{method="GET",route="\/",status_code="200"\}\s+1/);
    assert.equal(res.text.includes(process.env.METRICS_TOKEN), false);
  });

  it('8. GET /health/live succeeds independently of database availability', async () => {
    sequelize.authenticate = async () => {
      throw new Error('DB connection refused');
    };
    const res = await request('/health/live');
    assert.equal(res.status, 200);
    assert.equal(res.json.status, 'alive');
    assert.equal(typeof res.json.uptimeSeconds, 'number');
  });

  it('9. GET /health/ready returns 200 when database connectivity succeeds', async () => {
    const res = await request('/health/ready');
    assert.equal(res.status, 200);
    assert.equal(res.json.status, 'ready');
    assert.equal(res.json.checks.database, 'up');
  });

  it('10. GET /health/ready returns 503 safely when database is unavailable and increments error metric', async () => {
    sequelize.authenticate = async () => {
      throw new Error('postgres://user:secretpass@db.internal:5432/prod ECONNREFUSED');
    };
    const res = await request('/health/ready');
    assert.equal(res.status, 503);
    assert.equal(res.json.status, 'not_ready');
    assert.equal(res.json.checks.database, 'down');
    assert.equal(res.text.includes('secretpass'), false);
    assert.equal(res.text.includes('ECONNREFUSED'), false);

    const metricsText = await register.metrics();
    assert.match(metricsText, /typevex_db_connection_errors_total\{type="readiness_check"\}\s+1/);
  });

  it('11. Tracks error responses (500) and aborted client connections without double counting or leaking in-progress gauge', async () => {
    const isolatedApp = express();
    isolatedApp.use(metricsMiddleware);
    isolatedApp.get('/boom', () => {
      throw new Error('Unexpected failure');
    });
    isolatedApp.get('/hang', (req, res) => {
      // Wait for client abort without immediately responding
      req.on('close', () => {
        if (!res.writableEnded) {
          res.end();
        }
      });
    });
    isolatedApp.use((err, req, res, next) => {
      res.status(500).json({ success: false, message: 'Internal Server Error' });
    });

    const isolatedServer = await new Promise((resolve) => {
      const s = isolatedApp.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const port = isolatedServer.address().port;

      // 500 error route
      const errRes = await fetch(`http://127.0.0.1:${port}/boom`);
      assert.equal(errRes.status, 500);

      // Aborted connection
      await new Promise((resolve) => {
        const clientReq = http.request({
          hostname: '127.0.0.1',
          port,
          path: '/hang',
          method: 'GET'
        });
        clientReq.on('error', () => resolve());
        clientReq.end();
        setTimeout(() => {
          clientReq.destroy();
          resolve();
        }, 50);
      });

      // Give server a moment to process socket close
      await new Promise((resolve) => setTimeout(resolve, 50));

      const inProgress = await metrics.httpRequestsInProgress.get();
      assert.equal(inProgress.values[0]?.value, 0);

      const metricsText = await register.metrics();
      assert.match(metricsText, /typevex_http_requests_total\{method="GET",route="\/boom",status_code="500"\}\s+1/);
      assert.match(metricsText, /typevex_http_requests_total\{method="GET",route="\/hang",status_code="499"\}\s+1/);
    } finally {
      await new Promise((resolve) => isolatedServer.close(resolve));
    }
  });

  it('12. Excludes /metrics scrapes from HTTP request counter and duration metrics', async () => {
    await request('/metrics', {
      headers: { Authorization: `Bearer ${process.env.METRICS_TOKEN}` }
    });
    await request('/metrics'); // Even unauthorized scrape on /metrics is excluded

    const metricsText = await register.metrics();
    assert.equal(metricsText.includes('route="/metrics"'), false);
  });

  it('13. Records database query duration metrics via Sequelize hooks without exposing SQL', async () => {
    // Exercise Sequelize hooks directly in a mock-safe manner
    const fakeQuery = {};
    const options = { type: 'SELECT', sql: 'SELECT email, password FROM users WHERE id = 42' };

    await sequelize.runHooks('beforeQuery', options, fakeQuery);
    await sequelize.runHooks('afterQuery', options, fakeQuery);

    const metricsText = await register.metrics();
    assert.match(metricsText, /typevex_db_query_duration_seconds_count\{operation="SELECT"\}\s+1/);
    assert.match(metricsText, /typevex_db_pool_connections\{state="used"\}/);
    assert.equal(metricsText.includes('FROM users'), false);
    assert.equal(metricsText.includes('password'), false);

    // Ensure repeated instrumentation is idempotent
    instrumentSequelize(sequelize);
    await sequelize.runHooks('beforeQuery', options, fakeQuery);
    await sequelize.runHooks('afterQuery', options, fakeQuery);
    const afterSecondText = await register.metrics();
    assert.match(afterSecondText, /typevex_db_query_duration_seconds_count\{operation="SELECT"\}\s+2/);
  });

  it('14. Preserves existing /health endpoint behavior', async () => {
    const res = await request('/health');
    assert.equal(res.status, 200);
    assert.equal(res.json.status, 'up');
    assert.equal(res.json.database, 'connected');
  });

  it('15. Enforces readiness timeout and cleans up timers when DB hangs', async () => {
    let pendingTimer;
    sequelize.authenticate = () => new Promise((resolve) => {
      pendingTimer = setTimeout(resolve, 2000);
      if (typeof pendingTimer.unref === 'function') pendingTimer.unref();
    });

    await assert.rejects(
      () => checkDatabaseConnectivity(30),
      (err) => err && err.code === 'READINESS_TIMEOUT'
    );
    clearTimeout(pendingTimer);
  });

  it('16. Records DB connection error metrics when connectionManager.getConnection fails', async () => {
    const mockSequelize = {
      connectionManager: {
        getConnection: async () => {
          throw new Error('ConnectionAcquireTimeoutError: EMAXCONNSESSION max clients reached');
        },
        pool: { using: 1, available: 0, waiting: 2, maxSize: 1 }
      }
    };
    instrumentSequelize(mockSequelize);

    await assert.rejects(() => mockSequelize.connectionManager.getConnection({}));

    const metricsText = await register.metrics();
    assert.match(metricsText, /typevex_db_connection_errors_total\{type="pool_acquire"\}\s+1/);
  });
});
