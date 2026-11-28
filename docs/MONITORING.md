# TypeVex Production Monitoring Guide (Prometheus & Grafana Cloud)

This document describes the application-side Prometheus instrumentation, health probes, security controls, and Grafana Cloud integration for the TypeVex backend (`backend/server`).

---

## 1. Monitoring Architecture

TypeVex exposes Prometheus metrics directly from the Express Node.js backend using `prom-client`, without embedding Prometheus or Grafana servers inside the application.

```text
Incoming HTTP Traffic
        │
        ▼
┌──────────────────────────────────────────────────────────┐
│ Express App (backend/server/server.js)                   │
│  1. requestIdMiddleware                                  │
│  2. httpLoggerMiddleware (Pino, redacts Authorization)   │
│  3. metricsMiddleware (skips /metrics, normalizes route) │
│  4. CORS, Helmet, Rate Limiter, Compression              │
│  5. API Routes + Sequelize Query/Pool Instrumentation    │
│  6. Monitoring Routes:                                   │
│     • GET /metrics       (Bearer METRICS_TOKEN required) │
│     • GET /health/live   (Process liveness)              │
│     • GET /health/ready  (PostgreSQL readiness)          │
└──────────────────────────────────────────────────────────┘
        │  HTTPS Scrape (Authorization: Bearer <METRICS_TOKEN>)
        ▼
┌──────────────────────────────────────────────────────────┐
│ Grafana Alloy / Prometheus Agent (External Scraper)      │
│  Scrapes https://<your-backend-domain>/metrics           │
│  Remote-writes time series over HTTPS                    │
└──────────────────────────────────────────────────────────┘
        │
        ▼
┌──────────────────────────────────────────────────────────┐
│ Grafana Cloud (Hosted Prometheus + Dashboards + Alerts)  │
└──────────────────────────────────────────────────────────┘
```

### Key Design Principles
- **Centralized Registry**: `backend/server/config/metrics.js` creates a dedicated `prom-client` `Registry` and prevents duplicate metric registration.
- **Low-Cardinality Labels**: Express route patterns (e.g., `/profile/:email`, `/typing-test/stats/:email`) are used instead of raw URLs. Unmatched routes collapse to `unmatched`, and global middleware rejections collapse to `middleware`.
- **Zero PII Exposure**: User IDs, emails, JWTs, request bodies, query strings, and raw SQL statements are never placed in metric labels.
- **Resilience**: Metrics collection failures are isolated so they never crash HTTP handlers or cause unhandled exceptions.

---

## 2. Metrics Collected

All application metrics use the `typevex_` prefix.

### A. Default Node.js & Process Metrics
Collected automatically via `prom-client`'s `collectDefaultMetrics` plus an explicit uptime gauge:

| Metric Name | Type | Description |
| :--- | :--- | :--- |
| `typevex_process_cpu_user_seconds_total` | Counter | Total user CPU time spent in seconds. |
| `typevex_process_cpu_system_seconds_total` | Counter | Total system CPU time spent in seconds. |
| `typevex_process_cpu_seconds_total` | Counter | Total user + system CPU time spent in seconds. |
| `typevex_process_resident_memory_bytes` | Gauge | Resident set size (RSS) memory in bytes (OS-dependent). |
| `typevex_nodejs_heap_size_total_bytes` | Gauge | V8 total heap size in bytes. |
| `typevex_nodejs_heap_size_used_bytes` | Gauge | V8 used heap size in bytes. |
| `typevex_nodejs_external_memory_bytes` | Gauge | Memory used by C++ objects bound to V8 objects. |
| `typevex_nodejs_heap_space_size_*_bytes` | Gauge | V8 heap space sizes by space (`new_space`, `old_space`, etc.). |
| `typevex_nodejs_eventloop_lag_seconds` | Gauge | Measured Node.js event loop lag (plus `min`, `max`, `mean`, `stddev`, `p50`, `p90`, `p99`). |
| `typevex_nodejs_gc_duration_seconds` | Histogram | Garbage collection pause duration by `kind` (`major`, `minor`, `incremental`, `weakcb`). |
| `typevex_process_start_time_seconds` | Gauge | Process start time as a Unix timestamp. |
| `typevex_process_uptime_seconds` | Gauge | Node.js process uptime in seconds (`process.uptime()`). |

### B. HTTP Metrics
Recorded by `backend/server/middleware/metrics.middleware.js` (excluding `/metrics` itself):

| Metric Name | Type | Labels | Description |
| :--- | :--- | :--- | :--- |
| `typevex_http_requests_total` | Counter | `method`, `route`, `status_code` | Total HTTP requests completed. Client-aborted requests before response completion record `status_code="499"`. |
| `typevex_http_request_duration_seconds` | Histogram | `method`, `route` | HTTP request latency in seconds. Buckets: `0.05, 0.1, 0.2, 0.5, 1, 2, 5`. |
| `typevex_http_requests_in_progress` | Gauge | *(none)* | Number of HTTP requests currently in flight. |

### C. Database Metrics (PostgreSQL / Sequelize)
Instrumented passively in `backend/server/config/metrics.js` and attached in `backend/server/config/database.js`:

| Metric Name | Type | Labels | Description |
| :--- | :--- | :--- | :--- |
| `typevex_db_query_duration_seconds` | Histogram | `operation` | Sequelize query execution time in seconds. `operation` is normalized to `SELECT`, `INSERT`, `UPDATE`, `DELETE`, `UPSERT`, `BULKUPDATE`, `BULKDELETE`, `RAW`, or `OTHER` (SQL content is never recorded). |
| `typevex_db_pool_connections` | Gauge | `state` | Sequelize connection pool counts read passively during scrape (`used`, `idle`, `waiting`, `max`). Issues zero extra SQL queries. |
| `typevex_db_connection_errors_total` | Counter | `type` | Total DB connection, pool acquisition (`pool_acquire`), or readiness (`readiness_check`, `readiness_timeout`) errors. |

---

## 3. Endpoints

### Prometheus Scrape Endpoint
- **`GET /metrics`**
  - **Authentication**: Requires `Authorization: Bearer <METRICS_TOKEN>` (validated using constant-time comparison). Never uses user JWT authentication.
  - **Response**: Prometheus text exposition format (`Content-Type: text/plain; version=0.0.4; charset=utf-8`).
  - **Failure Modes**:
    - `401 Unauthorized`: Missing, malformed, or invalid Bearer token.
    - `503 Service Unavailable`: `METRICS_TOKEN` environment variable is unset/empty (fails closed so metrics are never publicly exposed).
  - **Excluded from HTTP Metrics**: Requests to `/metrics` are not counted in `typevex_http_*` metrics.

### Health Endpoints
- **`GET /health/live`** (Liveness probe)
  - Verifies the Node.js process is alive and responsive.
  - Independent of PostgreSQL availability.
  - Returns `200 OK`:
    ```json
    {
      "status": "alive",
      "uptimeSeconds": 124,
      "timestamp": "2026-11-28T13:30:00.000Z"
    }
    ```

- **`GET /health/ready`** (Readiness probe)
  - Verifies PostgreSQL connectivity via `sequelize.authenticate()` bounded by `HEALTH_CHECK_TIMEOUT_MS` (default `5000` ms).
  - Never exposes DB URLs, credentials, or internal exception details.
  - Returns `200 OK` when ready:
    ```json
    {
      "status": "ready",
      "checks": { "database": "up" },
      "timestamp": "2026-11-28T13:30:00.000Z"
    }
    ```
  - Returns `503 Service Unavailable` when PostgreSQL is unreachable or times out:
    ```json
    {
      "status": "not_ready",
      "checks": { "database": "down" },
      "timestamp": "2026-11-28T13:30:00.000Z"
    }
    ```

- **`GET /health`** (Legacy endpoint)
  - Retained unchanged for backwards compatibility with existing checks.

Both `/health/live` and `/health/ready` bypass the global `express-rate-limit` limiter so health probes are never throttled under traffic spikes.

---

## 4. Environment Variables

Configure these in your deployment platform (e.g., Render Environment Variables) and locally in `backend/server/.env`:

| Variable | Required | Default | Description |
| :--- | :--- | :--- | :--- |
| `METRICS_TOKEN` | **Yes (Production)** | *(unset)* | Secret Bearer token required to scrape `GET /metrics`. Generate a strong token with `openssl rand -hex 32`. |
| `HEALTH_CHECK_TIMEOUT_MS` | No | `5000` | Timeout in milliseconds for `/health/ready` database connectivity check. |
| `PORT` | Platform-set | `10000` | HTTP port bound by Express (`0.0.0.0:$PORT`). |

> **Security Note**: Never commit `.env` files or real `METRICS_TOKEN` values to Git. Pino redacts `Authorization` headers automatically, and the monitoring middleware never logs `METRICS_TOKEN`.

---

## 5. Testing Locally

### Automated Test Suite
Run the backend monitoring tests from `backend/server`:
```bash
cd backend/server
npm test
```

### Manual Endpoint Verification
Start the server in `backend/server`:
```bash
METRICS_TOKEN="dev-local-metrics-token" npm run dev
```

Verify liveness, readiness, unauthorized access, and authorized metrics scraping:
```bash
# 1. Liveness (always 200 if process is up)
curl -i http://localhost:10000/health/live

# 2. Readiness (200 if PostgreSQL is reachable, 503 otherwise)
curl -i http://localhost:10000/health/ready

# 3. Unauthorized /metrics (must return 401)
curl -i http://localhost:10000/metrics

# 4. Authorized /metrics (must return 200 with Prometheus text)
curl -s -H "Authorization: Bearer dev-local-metrics-token" http://localhost:10000/metrics | head -n 40
```

---

## 6. Configuring Grafana Cloud

Prometheus uses a pull model, while **Grafana Cloud Prometheus** receives metrics via `remote_write` (or Grafana Cloud Scrape / Integrations). Because TypeVex is deployed behind HTTPS (e.g., `https://typevex-1.onrender.com`), use **Grafana Alloy** (recommended by Grafana) or a lightweight **Prometheus Agent** to scrape `https://<your-backend-domain>/metrics` and push metrics to Grafana Cloud.

### Option A: Grafana Alloy Configuration (`config.alloy`)
Run Grafana Alloy on any lightweight host, sidecar, or cloud runner with your Grafana Cloud credentials:

```alloy
prometheus.scrape "typevex_backend" {
  targets = [
    { "__address__" = "typevex-1.onrender.com" },
  ]

  scheme          = "https"
  metrics_path    = "/metrics"
  scrape_interval = "30s"
  scrape_timeout  = "10s"

  authorization {
    type        = "Bearer"
    credentials = env("TYPEVEX_METRICS_TOKEN")
  }

  forward_to = [prometheus.remote_write.grafana_cloud.receiver]
}

prometheus.remote_write "grafana_cloud" {
  endpoint {
    url = env("GRAFANA_CLOUD_PROMETHEUS_URL")

    basic_auth {
      username = env("GRAFANA_CLOUD_PROMETHEUS_USER")
      password = env("GRAFANA_CLOUD_API_KEY")
    }
  }
}
```

### Option B: Standalone Prometheus Agent (`prometheus.yml`)
If using Prometheus in agent mode:

```yaml
global:
  scrape_interval: 30s
  scrape_timeout: 10s

scrape_configs:
  - job_name: "typevex-backend"
    scheme: https
    metrics_path: /metrics
    authorization:
      type: Bearer
      credentials: "<YOUR_METRICS_TOKEN>"
    static_configs:
      - targets: ["typevex-1.onrender.com"]

remote_write:
  - url: "<GRAFANA_CLOUD_PROMETHEUS_REMOTE_WRITE_URL>"
    basic_auth:
      username: "<GRAFANA_CLOUD_INSTANCE_ID>"
      password: "<GRAFANA_CLOUD_ACCESS_POLICY_TOKEN>"
```

### Deployment Platform Checks
1. Set `METRICS_TOKEN` in Render's **Environment** settings for the TypeVex backend service.
2. Ensure HTTPS is enforced by the platform (Render terminates TLS automatically and routes HTTPS to the app's `$PORT`).
3. Configure Render's **Health Check Path** to `/health/ready` (or `/health/live` if you want restarts decoupled from transient DB blips).
4. Verify from your scraper host:
   ```bash
   curl -s -o /dev/null -w "%{http_code}\n" \
     -H "Authorization: Bearer $METRICS_TOKEN" \
     https://typevex-1.onrender.com/metrics
   ```
   Expected output: `200`.

---

## 7. Recommended Grafana Dashboard PromQL Queries

### Core Golden Signals (Required)
- **Total requests per minute**:
  ```promql
  sum(rate(typevex_http_requests_total[1m])) * 60
  ```

- **Average response time (seconds)**:
  ```promql
  sum(rate(typevex_http_request_duration_seconds_sum[5m])) / sum(rate(typevex_http_request_duration_seconds_count[5m]))
  ```

- **5xx error percentage**:
  ```promql
  100 * sum(rate(typevex_http_requests_total{status_code=~"5.."}[5m])) / sum(rate(typevex_http_requests_total[5m]))
  ```

### Additional Production Queries
- **p95 HTTP latency by route (seconds)**:
  ```promql
  histogram_quantile(0.95, sum by (le, route) (rate(typevex_http_request_duration_seconds_bucket[5m])))
  ```

- **Requests per minute by route & status code**:
  ```promql
  sum by (route, status_code) (rate(typevex_http_requests_total[5m])) * 60
  ```

- **Currently active in-flight HTTP requests**:
  ```promql
  typevex_http_requests_in_progress
  ```

- **Node.js event loop lag (p99 in seconds)**:
  ```promql
  typevex_nodejs_eventloop_lag_p99_seconds
  ```

- **Heap memory used vs total (bytes)**:
  ```promql
  typevex_nodejs_heap_size_used_bytes / typevex_nodejs_heap_size_total_bytes * 100
  ```

- **Database query p95 duration by operation**:
  ```promql
  histogram_quantile(0.95, sum by (le, operation) (rate(typevex_db_query_duration_seconds_bucket[5m])))
  ```

- **Database pool usage (`used` vs `max`)**:
  ```promql
  typevex_db_pool_connections
  ```

- **Database connection errors per minute**:
  ```promql
  sum by (type) (rate(typevex_db_connection_errors_total[5m])) * 60
  ```

---

## 8. Known Limitations & Additional Infrastructure Requirements

1. **Cluster Mode / Horizontal Scaling**:
   - `prom-client` stores metrics in-memory per Node.js process. If `ENABLE_CLUSTER=true` is enabled or multiple Render instances run behind a single load-balanced hostname, scraping `/metrics` hits whichever worker/instance handles that connection.
   - For multi-worker cluster mode (`ENABLE_CLUSTER=true`), aggregate worker registries via `prom-client`'s `AggregatorRegistry` over IPC. For multi-instance horizontal scaling, scrape individual pod/instance endpoints via service discovery rather than a single load-balanced URL.
2. **External Scraper Needed for Grafana Cloud**:
   - Grafana Cloud does not directly pull arbitrary private/token-protected endpoints unless configured via a scraper (Grafana Alloy, Prometheus Agent, or Grafana Cloud Synthetic/Integration). You must deploy/run an external Alloy or Prometheus scraper that `remote_write`s to Grafana Cloud.
3. **PostgreSQL & PgBouncer Server-Side Metrics**:
   - Application-level Sequelize hooks measure query latency from Node's perspective and local Sequelize pool counts (`max: 1` in production).
   - Server-side PostgreSQL metrics (total PgBouncer active/waiting clients across all services, table bloat, index hit ratio, disk IOPS, replication lag, slow SQL text) require infrastructure-level monitoring such as `postgres_exporter` or your managed database provider's native metrics.
4. **Process Restarts & Free-Tier Sleep**:
   - In-memory counters reset to `0` on process restart or Render instance spin-down. Use Prometheus `rate()` / `increase()` functions, which handle counter resets automatically.
