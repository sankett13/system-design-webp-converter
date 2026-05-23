# WebP Converter — Architecture Diagram

> Copy this diagram into draw.io, Excalidraw, or Miro for a clean image to post on LinkedIn.

---

## High-Level Architecture

```
┌─────────────────────────────────────────────────────────────────────────┐
│                           INTERNET (Port 80)                           │
│                              Client/Browser                            │
└───────────────────────────────────┬─────────────────────────────────────┘
                                    │
                                    ▼
                      ┌──────────────────────────┐
                      │         NGINX            │
                      │   Reverse Proxy :80      │
                      │                          │
                      │  ● Rate Limit (10r/s)    │
                      │  ● Load Balance          │
                      │  ● Static File Cache     │
                      │  ● Request Buffering     │
                      └──────┬───────────────────┘
                             │
              ┌──────────────┼──────────────┐
              │              │              │
              ▼              ▼              ▼
     ┌────────────────┐┌────────────────┐┌────────────────┐
     │   APP:3001     ││   APP:3002     ││   APP:3003     │
     │   Express      ││   Express      ││   Express      │
     │   Node.js 20   ││   Node.js 20   ││   Node.js 20   │
     │                ││                ││                │
     │ POST /convert  ││ POST /convert  ││ POST /convert  │
     │ GET /status/:id││ GET /status/:id││ GET /status/:id│
     │ GET /health    ││ GET /health    ││ GET /health    │
     └────┬───────────┘└────┬───────────┘└────┬───────────┘
          │                 │                 │
          └─────────────────┼─────────────────┘
                            │
                            ▼
          ┌─────────────────────────────────────────────┐
          │                 REDIS :6379                  │
          │                                              │
          │  ┌────────────────┐  ┌────────────────────┐  │
          │  │  Cache Layer   │  │   Bull Queue       │  │
          │  │                │  │                    │  │
          │  │  webp:<hash>   │  │  image-conversion  │  │
          │  │  → JSON Result │  │  → Job Lifecycle   │  │
          │  │  TTL: 3600s    │  │  → Retry (3x)     │  │
          │  └────────────────┘  └─────────┬──────────┘  │
          └─────────────────────────────────┼────────────┘
                                            │
                                            ▼
                            ┌──────────────────────────┐
                            │     WORKER               │
                            │  Bull Queue Consumer     │
                            │                          │
                            │  1. sharp.toWebp()       │
                            │  2. Cache in Redis       │
                            │  3. Log to PostgreSQL    │
                            │  4. Cleanup temp files   │
                            └──────────────────────────┘
                                            │
                               ┌────────────┼────────────┐
                               │            │            │
                               ▼            ▼            ▼
                     ┌──────────────┐ ┌──────────┐ ┌──────────┐
                     │  PostgreSQL  │ │  Shared  │ │  Shared  │
                     │    :5432     │ │ Volumes  │ │ Volumes  │
                     │              │ │ uploads/ │ │ output/  │
                     │ conversions  │ │ (temp)   │ │ (.webp)  │
                     │ table        │ │          │ │          │
                     └──────────────┘ └──────────┘ └────┬─────┘
                                                         │
                                                         ▼
                                              ┌──────────────────┐
                                              │   NGINX CACHE    │
                                              │  /output/        │
                                              │  expires 30d     │
                                              └──────────────────┘
```

---

## Full Request Lifecycle (New Image Upload)

```
  CLIENT                     NGINX                    APP                      REDIS                    WORKER                POSTGRES
    │                          │                       │                        │                        │                     │
    │  POST /convert + PNG     │                       │                        │                        │                     │
    │─────────────────────────>│                       │                        │                        │                     │
    │                          │  limit_req (10r/s)    │                        │                        │                     │
    │                          │  least_conn → app1    │                        │                        │                     │
    │                          │──────────────────────>│                        │                        │                     │
    │                          │                       │  SHA-256(file)         │                        │                     │
    │                          │                       │───────────────────────>│                        │                     │
    │                          │                       │  GET webp:<hash>       │                        │                     │
    │                          │                       │<───────────────────────│                        │                     │
    │                          │                       │                        │                        │                     │
    │                          │                       │  ┌─ MISS ──────────────┤                        │                     │
    │                          │                       │  │                    │                        │                     │
    │                          │                       │  ADD job to queue     │                        │                     │
    │                          │                       │───────────────────────>│                        │                     │
    │                          │                       │                        │  (stored in Redis)     │                     │
    │                          │                       │  respond 202           │                        │                     │
    │                          │                       │  { job_id: "5" }      │                        │                     │
    │                          │<──────────────────────│                        │                        │                     │
    │  { source:"queued",      │                       │                        │                        │                     │
    │    job_id: "5" }         │                       │                        │                        │                     │
    │<─────────────────────────│                       │                        │                        │                     │
    │                          │                       │                        │                        │                     │
    │  ── Poll Loop ────────►  │                       │                        │                        │                     │
    │                          │                       │                        │                        │                     │
    │  GET /status/5           │                       │                        │                        │                     │
    │─────────────────────────>│──────────────────────>│                        │                        │                     │
    │                          │                       │  getJob(5).getState()  │                        │                     │
    │                          │                       │───────────────────────>│                        │                     │
    │                          │                       │<───────────────────────│                        │                     │
    │                          │                       │  { status:"active",    │                        │                     │
    │                          │                       │    progress: 60 }      │                        │                     │
    │                          │<──────────────────────│                        │                        │                     │
    │<─────────────────────────│                       │                        │                        │                     │
    │                          │                       │                        │                        │                     │
    │                          │                       │                        │  (Worker picks up)     │                     │
    │                          │                       │                        │<───────────────────────│                     │
    │                          │                       │                        │                        │                     │
    │                          │                       │                        │  job.progress(10)      │                     │
    │                          │                       │                        │  sharp.toWebp(file)    │                     │
    │                          │                       │                        │  job.progress(60)      │                     │
    │                          │                       │                        │                        │                     │
    │                          │                       │  SET webp:<hash>       │                        │                     │
    │                          │                       │<───────────────────────│                        │                     │
    │                          │                       │                        │  job.progress(80)      │                     │
    │                          │                       │                        │  INSERT INTO           │                     │
    │                          │                       │                        │─────────────────────────────────────────>│
    │                          │                       │                        │  job.progress(100)     │                     │
    │                          │                       │                        │  return output         │                     │
    │                          │                       │                        │  mark completed        │                     │
    │                          │                       │                        │<───────────────────────│                     │
    │                          │                       │                        │                        │                     │
    │  GET /status/5 (poll)    │                       │                        │                        │                     │
    │─────────────────────────>│──────────────────────>│                        │                        │                     │
    │                          │                       │  getJob(5).getState()  │                        │                     │
    │                          │                       │───────────────────────>│                        │                     │
    │                          │                       │<───────────────────────│                        │                     │
    │                          │                       │  { status:"completed"  │                        │                     │
    │                          │                       │    webp_url, size... } │                        │                     │
    │                          │<──────────────────────│                        │                        │                     │
    │<─────────────────────────│                       │                        │                        │                     │
    │                          │                       │                        │                        │                     │
    │  GET /output/<hash>.webp │                       │                        │                        │                     │
    │─────────────────────────>│                       │                        │                        │                     │
    │                          │  Served from disk    │                        │                        │                     │
    │                          │  expires 30d         │                        │                        │                     │
    │  Content-Type: image/webp│                       │                        │                        │                     │
    │<─────────────────────────│                       │                        │                        │                     │
```

---

## Docker Container Map

```
┌─────────────────────────────────────────────────────────────────────────┐
│                     DOCKER HOST                                         │
│                                                                         │
│  ┌─────────────────────────────────────────────────────────────────┐    │
│  │                    Docker Network                               │    │
│  │              172.18.0.0/16  (webp-converter_default)            │    │
│  │                                                                 │    │
│  │  ┌──────────┐  ┌──────────┐  ┌──────────┐  ┌────────────────┐   │    │
│  │  │  nginx   │  │  app1    │  │  app2    │  │     app3       │   │    │
│  │  │  :80     │  │  :3001   │  │  :3002   │  │    :3003       │   │    │
│  │  │  alpine  │  │ node:20  │  │ node:20  │  │   node:20      │   │    │
│  │  └────┬─────┘  └────┬─────┘  └────┬─────┘  └──────┬─────────┘   │    │
│  │       │             │             │               │             │    │
│  │       │    ┌────────┴─────────────┴───────────────┘             │    │
│  │       │    │                                                    │    │
│  │       │    ▼                                                    │    │
│  │       │  ┌──────────────────────────────────────────────┐       │    │
│  │       │  │          Shared Docker Volumes               │       │    │
│  │       │  │  ./app/uploads/  ← temp files                │       │    │
│  │       │  │  ./app/output/   ← .webp files               │       │    │
│  │       │  └──────────────────────────────────────────────┘       │    │
│  │       │                                                         │    │
│  │       │         ┌──────────────────┐  ┌──────────────────┐      │    │
│  │       │         │    postgres:16   │  │    redis:7       │      │    │
│  │       │         │      :5432       │  │     :6379        │      │    │
│  │       │         │  + pgdata volume │  │  (in-memory)     │      │    │
│  │       │         └──────────────────┘  └──────────────────┘      │    │
│  │       │                                                         │    │
│  │       ▼                                                         │    │
│  │  ┌────────────────────────────────────────────────────┐         │    │
│  │  │                   worker                           │         │    │
│  │  │               node:20 (same image,                 │         │    │
│  │  │            different CMD: worker.js)               │         │    │
│  │  └────────────────────────────────────────────────────┘         │    │
│  └─────────────────────────────────────────────────────────────────┘    │
│                                                                         │
│  ═══════════════════ Host Ports ════════════════════════════════════    │
│  80 → nginx:80     5432 → postgres:5432     6379 → redis:6379           │
│  3001 → app1:3001  3002 → app2:3002        3003 → app3:3003             │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## System Design Decisions Visual

```
┌─────────────────────────────────────────────────────────────────────────┐
│                    WHY THIS ARCHITECTURE?                               │
├─────────────────────────────────────────────────────────────────────────┤
│                                                                         │
│  SCALABILITY                    RESILIENCE                              │
│  ┌─────────────────────────┐   ┌──────────────────────────────────┐    │
│  │ ● 3 app instances       │   │ ● Nginx health checks           │    │
│  │ ● least_conn LB         │   │ ● max_fails=3 → auto-remove     │    │
│  │ ● Stateless apps        │   │ ● Bull retry 3x (exponential)   │    │
│  │ ● Scale horizontally    │   │ ● Graceful degradation          │    │
│  └─────────────────────────┘   │   (Redis/DB down → still works)  │    │
│                                └──────────────────────────────────┘    │
│                                                                         │
│  PERFORMANCE                    OBSERVABILITY                           │
│  ┌─────────────────────────┐   ┌──────────────────────────────────┐    │
│  │ ● Nginx proxy_cache    │   │ ● Morgan HTTP logging            │    │
│  │ ● Redis metadata cache │   │ ● Bull job lifecycle events      │    │
│  │ ● Browser expires 30d  │   │ ● PostgreSQL conversion history  │    │
│  │ ● Sharp (libvips)      │   │ ● docker compose logs            │    │
│  └─────────────────────────┘   └──────────────────────────────────┘    │
│                                                                         │
│  SECURITY                       ASYNC PROCESSING                       │
│  ┌─────────────────────────┐   ┌──────────────────────────────────┐    │
│  │ ● Rate limit (2 layers)│   │ ● Bull queue (Redis-backed)      │    │
│  │ ● Nginx: 10r/s burst20 │   │ ● API returns 202 + job_id      │    │
│  │ ● Redis: 10/min per IP │   │ ● Worker converts in background  │    │
│  │ ● Input validation     │   │ ● Client polls /status/:id       │    │
│  │ ● File size limit 5MB  │   │ ● CPU isolation (API ≠ worker)   │    │
│  └─────────────────────────┘   └──────────────────────────────────┘    │
│                                                                         │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## Technology Stack

```
┌──────────────┬──────────────────────┬──────────────────────────────────┐
│  Layer       │  Technology          │  Purpose                        │
├──────────────┼──────────────────────┼──────────────────────────────────┤
│  Frontend    │  HTML + Vanilla JS   │  Drag-drop upload, live polling  │
│  API         │  Node.js + Express   │  REST endpoints, static files   │
│  Proxy       │  Nginx (alpine)      │  Reverse proxy, LB, caching     │
│  Queue       │  Bull (Node.js)      │  Async job processing           │
│  Worker      │  Node.js + Sharp     │  Background image conversion    │
│  Cache       │  Redis 7             │  Metadata cache + queue backend │
│  Database    │  PostgreSQL 16       │  Conversion history & analytics │
│  Runtime     │  Docker Compose      │  Multi-container orchestration  │
│  Image Proc  │  Sharp (libvips)     │  Fast WebP conversion           │
│  Host        │  Oracle Cloud (ARM)  │  Free-tier compute              │
└──────────────┴──────────────────────┴──────────────────────────────────┘
```
