# WebP Converter — System Design Architecture

## Project Overview

**Problem:** Developers need WebP images for web performance but tools are scattered. A dedicated service that accepts PNG/JPG/SVG and returns WebP, with caching and CDN-ready delivery.

**Core goal:** Simple image conversion wrapped in production-grade system design patterns.

---

## System Architecture

```
                          ┌─────────────┐
                          │   Client /   │
                          │    Browser   │
                          └──────┬──────┘
                                 │ HTTP :80
                                 ▼
                     ┌─────────────────────┐
                     │     Nginx (:80)     │
                     │  Reverse Proxy      │
                     │  rate=10r/s burst20 │
                     │  least_conn balance │
                     │  WebP cache on disk │
                     └──────┬──────────────┘
                            │
             ┌──────────────┼──────────────┐
             │              │              │
             ▼              ▼              ▼
       ┌──────────┐  ┌──────────┐  ┌──────────┐
       │  app1    │  │  app2    │  │  app3    │
       │  :3001   │  │  :3002   │  │  :3003   │
       │Node/Exp. │  │Node/Exp. │  │Node/Exp. │
       └────┬─────┘  └────┬─────┘  └────┬─────┘
            │             │             │
            └─────────────┼─────────────┘
                          │
            ┌─────────────┼─────────────────────────┐
            │             │                         │
            ▼             ▼                         ▼
      ┌──────────┐  ┌──────────┐             ┌──────────┐
      │PostgreSQL│  │  Redis   │             │  Worker  │
      │  :5432   │  │  :6379   │             │ Bull MQ  │
      │conversion│  │ webp:hash│◄───jobs─────│  async   │
      │ history  │  │ Bull job │             │ converter│
      │          │  │  queue   │             │          │
      └──────────┘  └──────────┘             └──────────┘
```

---

## Components

### 1. Nginx — Entry Point (`nginx/nginx.conf`)

```
Role:   Reverse proxy, load balancing, rate limiting, static file serving
Port:   80
```

**Config highlights:**
- `upstream` with `least_conn` across 3 app containers
- Rate limiting: `limit_req_zone` at **10 requests/second** per IP, burst 20
- `client_max_body_size 10m` — rejects oversized uploads early
- `proxy_request_buffering on` — buffers upload body before forwarding
- WebP static files served from `/output/` with `expires 30d` + `Cache-Control: public, immutable`
- `proxy_cache` layer for cached responses (10MB zone, 1GB max, 60min inactive)
- Fallback `@backend` for cache misses on output files

```nginx
upstream app_servers {
    least_conn;
    server app1:3001 max_fails=3 fail_timeout=30s;
    server app2:3002 max_fails=3 fail_timeout=30s;
    server app3:3003 max_fails=3 fail_timeout=30s;
}
```

### 2. App Servers — Node.js + Express (`app/server.js`)

```
Role:    API gateway — accepts uploads, enqueues jobs, polls status
Port:    3001, 3002, 3003
Scaling: Stateless — add more containers behind Nginx
```

**Modules:**

| File | Responsibility |
|------|----------------|
| `app/server.js` | Express entry, morgan logging, `/health`, `/status` routes |
| `app/routes/convert.js` | `POST /convert` (enqueue), `GET /status/:jobId` (poll) |
| `app/services/queue.js` | Bull queue — enqueue conversion jobs, expose queue reference |
| `app/services/converter.js` | Wraps `sharp` library — reads input, writes WebP (quality 80) |
| `app/services/cache.js` | ioredis client — `get/set` with 3600s TTL, graceful degradation |
| `app/services/db.js` | pg Pool — auto-creates `conversions` table, `isConnected()` helper |
| `app/middleware/rateLimit.js` | Redis-backed sliding window: 10 req/min per IP |

### 3. Worker — Bull Queue Consumer (`app/worker.js`)

```
Role:    Background job processor — picks up conversion jobs from Bull queue
Scaling: Multiple workers consume from the same queue (compete for jobs)
```

```js
// Worker processes jobs from the Bull queue
getQueue().process(async (job) => {
  const { filePath, fileHash, originalName, ... } = job.data;

  job.progress(10);       // 10% — start conversion
  const output = await converter.toWebp(filePath, fileHash);

  job.progress(60);       // 60% — store in Redis cache
  await cache.set(fileHash, JSON.stringify(output));

  job.progress(80);       // 80% — log to PostgreSQL
  await db.query('INSERT INTO conversions ...');

  job.progress(90);       // 90% — cleanup
  fs.unlinkSync(filePath);

  job.progress(100);      // 100% — return result (stored as job.returnvalue)
  return output;
});
```

**Why a separate worker?**
- Conversion is CPU-bound (sharp uses libvips). A separate worker keeps the API responsive.
- If conversion takes 10s, the API returns a `job_id` in 50ms. The client polls for the result.
- Multiple workers can process conversions in parallel without blocking API requests.

### 4. Bull Queue — Job Orchestration (`app/services/queue.js`)

Bull stores job data in Redis. Each job has a lifecycle:

```
waiting → delayed → active → completed / failed
```

| Feature | Setting |
|---------|---------|
| Queue name | `image-conversion` |
| Attempts | 3 (retries on failure) |
| Backoff | Exponential, starting at 2s |
| Redis cleanup | Remove 100 completed / 50 failed jobs |

### 5. PostgreSQL — Metadata Store (`db/init.sql`)

```sql
conversions (
  id              SERIAL PRIMARY KEY,
  original_name   VARCHAR(255),
  original_hash   VARCHAR(64) UNIQUE,     -- SHA-256 dedup key
  original_size   INTEGER,                 -- bytes before conversion
  webp_size       INTEGER,                 -- bytes after conversion
  format          VARCHAR(50),             -- MIME type
  compression_ratio DECIMAL(5,2),          -- percentage saved
  client_ip       VARCHAR(45),
  created_at      TIMESTAMP DEFAULT NOW()
);
```

Indexed on `original_hash` (for fast dedup lookups) and `created_at` (for analytics queries).

### 6. Redis — Cache + Queue Backend (`app/services/cache.js`)

| Feature | Implementation |
|---------|----------------|
| Cache key | `webp:<sha256_hash>` |
| Value | JSON string: `{ webp_url, webp_path, size, hash, ... }` |
| TTL | 3600 seconds (1 hour) |
| Bull backend | Bull uses Redis lists/streams for job queues |
| Connection | `lazyConnect: true` — doesn't block startup |
| Degradation | All calls wrapped in try-catch; returns `null` on failure |

**Why two-tier caching (Nginx + Redis)?**

| Layer | Caches | Benefit |
|-------|--------|---------|
| Nginx `proxy_cache` | Full HTTP response (binary WebP) | Serves static files without hitting app at all |
| Redis | Metadata hash + Bull job state | Avoids reconversion; tracks job lifecycle |

### 7. Load Balancing Strategy (`nginx/nginx.conf`)

| Strategy | Setting |
|----------|---------|
| Algorithm | `least_conn` — picks the least-loaded instance |
| Health checks | `max_fails=3 fail_timeout=30s` — auto-remove dead instances |
| Sticky sessions | Not needed (stateless app, shared Redis cache) |

**Verified:** 3 consecutive `/health` requests hit app1, app2, app3 in rotation.

---

## Request Lifecycle (Walkthrough)

```
Client           Nginx(:80)          App(:300X)           Redis            Worker           PostgreSQL
  │                  │                  │                  │                 │                  │
  │ POST /convert    │                  │                  │                 │                  │
  │ + PNG            │                  │                  │                 │                  │
  │─────────────────>│                  │                  │                 │                  │
  │                  │ limit_req check  │                  │                 │                  │
  │                  │ least_conn       │                  │                 │                  │
  │                  │─────────────────>│                  │                 │                  │
  │                  │                  │ SHA-256(file)    │                 │                  │
  │                  │                  │─────────────────>│                 │                  │
  │                  │                  │ GET webp:<hash>  │                 │                  │
  │                  │                  │<─────────────────│                 │                  │
  │                  │                  │                  │                 │                  │
  │                  │   ┌─ HIT ────────┤ return cached    │                 │                  │
  │                  │   │              │<──────────────────────────────────────────────────────│
  │                  │   │              │ respond JSON     │                 │                  │
  │                  │   │              │──────────────────│                 │                  │
  │                  │   │              │                  │                 │                  │
  │                  │   └─ MISS ───────┤ ADD job to queue │                 │                  │
  │                  │                  │─────────────────>│                 │                  │
  │                  │                  │                  │  (job stored)   │                  │
  │                  │                  │ respond 202      │                 │                  │
  │                  │                  │ { job_id: "1" }  │                 │                  │
  │<─────────────────│                  │                  │                 │                  │
  │                  │                  │                  │                 │                  │
  │ ── async ──────► │                  │                  │                 │                  │
  │                  │                  │                  │─────────────────>                  │
  │                  │                  │                  │  worker picks   │                  │
  │                  │                  │                  │  up job         │                  │
  │                  │                  │                  │  progress(10)   │                  │
  │                  │                  │                  │                 │  sharp.toWebp()  │
  │                  │                  │                  │                 │  progress(60)    │
  │                  │                  │                  │ SET webp:<hash> │                  │
  │                  │                  │                  │<────────────────│                  │
  │                  │                  │                  │ progress(80)    │                  │
  │                  │                  │                  │                 │─────────────────>│
  │                  │                  │                  │                 │ INSERT conversion│
  │                  │                  │                  │ progress(90)    │                  │
  │                  │                  │                  │ progress(100)   │                  │
  │                  │                  │                  │ complete(job)   │                  │
  │                  │                  │                  │<────────────────│                  │
  │                  │                  │                  │                 │                  │
  │                  │                  │                  │                 │                  │
  │ GET /status/1    │                  │                  │                 │                  │
  │─────────────────>│─────────────────>│                  │                 │                  │
  │                  │                  │ GET job state    │                 │                  │
  │                  │                  │─────────────────>│                 │                  │
  │                  │                  │<─────────────────│                 │                  │
  │                  │                  │ respond          │                 │                  │
  │                  │                  │ { status:"completed", result }     │                  │
  │<─────────────────│                  │                  │                 │                  │
```

---

## Docker Setup (`docker-compose.yml`)

```
7 services:
  app1, app2, app3  →  webp-converter-app (Node.js 20-alpine)
  worker            →  webp-converter-worker (same image, different CMD)
  nginx             →  nginx:alpine
  postgres          →  postgres:16-alpine  (healthy check: pg_isready)
  redis             →  redis:7-alpine       (healthy check: redis-cli ping)
```

| Service | Ports | Command | Depends On |
|---------|-------|---------|------------|
| nginx | 80 → 80 | default CMD | app1, app2, app3 |
| app1-3 | 3001-3003 | `node app/server.js` | postgres, redis (healthy) |
| worker | — | `node app/worker.js` | postgres, redis (healthy) |
| postgres | 5432 | default CMD | — |
| redis | 6379 | default CMD | — |

**Volumes:**
- `pgdata` — persistent PostgreSQL data
- `./app/uploads` (bind mount) — shared temp uploads (accessible from host)
- `./app/output` (bind mount) — shared WebP output files + mounted into Nginx

---

## Key Design Decisions

| Concern | Decision | Why |
|---------|----------|-----|
| Async conversion | Bull queue + worker | CPU-bound sharp runs in background, API stays responsive |
| Job persistence | Bull stores jobs in Redis | Survives worker crash; retries up to 3 times |
| Cache check first | Check Redis before enqueuing | Avoids queuing a job for an already-converted image |
| Stateless apps | No session, no local state | Scale horizontally by adding containers |
| Shared cache | Redis external | All instances see same cache, no duplication |
| File storage | Host bind mounts | WebP files visible directly on host filesystem |
| Image lib | `sharp` (libvips) | 4x faster than ImageMagick, WebP native |
| Caching | Nginx (response) + Redis (metadata + jobs) | Three-tier: Nginx saves responses, Redis saves reprocessing + job state |
| DB writes | Fire-and-forget (`.catch(() => {}))` | Conversion is primary flow, DB write is secondary |
| Rate limiting | Nginx `limit_req` + Redis backend | Nginx handles distributed rate before app |
| Load balancing | `least_conn` | Better than round-robin for variable-size requests |
| Graceful degradation | Redis/DB failures caught silently | App works without cache/DB, just slower |

---

## Project Structure

```
webp-converter/
├── app/
│   ├── server.js              # Express entry, /health, /status routes
│   ├── worker.js              # Bull queue consumer — background conversion
│   ├── routes/
│   │   └── convert.js         # POST /convert (enqueue) + GET /status/:jobId
│   ├── services/
│   │   ├── converter.js       # sharp → WebP (quality 80)
│   │   ├── cache.js           # ioredis — get/set with 1hr TTL
│   │   ├── db.js              # pg Pool — schema auto-init, isConnected()
│   │   └── queue.js           # Bull queue — enqueue jobs, expose queue ref
│   └── middleware/
│       └── rateLimit.js       # Redis-backed 10 req/min per IP
├── nginx/
│   └── nginx.conf             # least_conn upstream, limit_req, proxy_cache
├── db/
│   └── init.sql               # conversions table + indexes
├── docker-compose.yml         # 7 services: nginx + 3 apps + worker + postgres + redis
├── app.Dockerfile             # Node 20-alpine image with sharp deps
├── postman_collection.json    # Importable Postman collection
├── .env.example
├── .env
├── package.json
└── ARCHITECTURE.md            # This file
```

---

## Verification

| Test | Command | Result |
|------|---------|--------|
| Enqueue job | `curl -X POST http://localhost/convert -F "image=@photo.png"` | `{"source":"queued","job_id":"1","poll_url":"/status/1"}` |
| Poll status | `curl http://localhost/status/1` | `{"status":"completed", "webp_url":"/output/...", ...}` |
| Cache hit | `curl -X POST http://localhost/convert -F "image=@photo.png"` | `{"source":"cache", ...}` (no job created) |
| Load balancing | `curl http://localhost/health` (x3) | app3, app1, app2 |
| Static WebP | `curl http://localhost/output/<hash>.webp` | 200, `Content-Type: image/webp` |
| Nginx rate limit | Rapid requests | 502 after burst exhausted |
| Redis rate limit | 11th request in 60s | `429 Too Many Requests` |

---

## Future Enhancements

- **S3/CDN storage** instead of local bind mounts
- **Webhook callback** when async conversion completes (instead of polling)
- **SSL termination** in Nginx (Let's Encrypt)
- **Kubernetes** deployment with `Deployment` + `Service` + `Ingress`
- **Prometheus + Grafana** for conversion metrics and queue depth
- **gRPC** between API and worker services
