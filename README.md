<div align="center">

<img src="https://raw.githubusercontent.com/tandpfun/skill-icons/main/icons/NodeJS-Dark.svg" height="46" alt="NodeJS" />
<img src="https://raw.githubusercontent.com/tandpfun/skill-icons/main/icons/TypeScript.svg" height="46" alt="TypeScript" />
<img src="https://raw.githubusercontent.com/tandpfun/skill-icons/main/icons/PostgreSQL-Dark.svg" height="46" alt="PostgreSQL" />
<img src="https://raw.githubusercontent.com/tandpfun/skill-icons/main/icons/React-Dark.svg" height="46" alt="React" />
<img src="https://raw.githubusercontent.com/tandpfun/skill-icons/main/icons/Vite-Dark.svg" height="46" alt="Vite" />
<img src="https://raw.githubusercontent.com/tandpfun/skill-icons/main/icons/Docker.svg" height="46" alt="Docker" />

<h1>JobFlow</h1>
<h3>A Distributed, Fault-Tolerant Job Scheduling Platform</h3>

<p>
  <img src="https://img.shields.io/badge/Node.js-20+-3C873A?logo=node.js&logoColor=white" alt="Node.js 20+">
  <img src="https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript&logoColor=white" alt="TypeScript">
  <img src="https://img.shields.io/badge/Database-PostgreSQL-4169E1?logo=postgresql&logoColor=white" alt="PostgreSQL">
  <img src="https://img.shields.io/badge/API-Fastify-000000?logo=fastify&logoColor=white" alt="Fastify">
  <img src="https://img.shields.io/badge/ORM-Drizzle-C5F74F" alt="Drizzle ORM">
  <img src="https://img.shields.io/badge/Architecture-Distributed-8A2BE2" alt="Distributed Architecture">
  <img src="https://img.shields.io/badge/License-MIT-brightgreen" alt="License">
</p>

<p><em>Zero-dependency job orchestration — no Redis, no RabbitMQ, no external broker. Just PostgreSQL, done right.</em></p>

</div>

---

## Table of Contents

- [Overview](#overview)
- [Why JobFlow](#why-jobflow)
- [Feature Matrix](#feature-matrix)
- [Screenshots](#screenshots)
- [Architecture](#architecture)
- [Entity-Relationship Model](#entity-relationship-model)
- [Repository Structure](#repository-structure)
- [Getting Started](#getting-started)
- [Environment Variables](#environment-variables)
- [Running the Cluster](#running-the-cluster)
- [REST API Reference](#rest-api-reference)
- [Job Lifecycle](#job-lifecycle)
- [Design Decisions & Trade-offs](#design-decisions--trade-offs)
- [Testing](#testing)
- [Roadmap](#roadmap)
- [Contributing](#contributing)
- [License](#license)

---

## Overview

**JobFlow** is a production-inspired background job processing system for the Node.js ecosystem. Instead of bolting on Redis (BullMQ) or RabbitMQ, it leans entirely on **PostgreSQL** — using `SELECT ... FOR UPDATE SKIP LOCKED` for atomic, race-free job claiming — to deliver guaranteed **at-least-once execution** with one less moving part in your infrastructure.

On top of that reliable core sits a real-time **React + Vite dashboard** for observability and control: queue management, live job tracking over WebSockets, worker fleet health, and a Dead Letter Queue with AI-assisted failure analysis.

> 🔗 **Repository:** [github.com/brardilraj/Distributed-Job-Scheduler](https://github.com/brardilraj/Distributed-Job-Scheduler)

---

## Why JobFlow

Most teams reach for Redis-backed queues by default. JobFlow makes the case for a different default:

| | Redis / BullMQ | JobFlow (PostgreSQL) |
|---|---|---|
| Extra infrastructure | Yes — a whole separate service to run, monitor, and back up | **No** — reuses the database you already operate |
| Durability | In-memory, needs AOF/RDB tuning to avoid data loss | **ACID-durable by default** |
| Consistency with app data | Jobs live outside your relational data — joins are awkward | **Jobs are foreign-keyed straight to your projects/users** |
| Analytical queries | Limited | **Plain SQL** — p95 latency, throughput, failure trends, all just `SELECT` |
| Raw throughput | 50k+ jobs/sec | ~5k–10k jobs/sec (plenty for the vast majority of B2B workloads) |

If you're building an internal tool, a SaaS backend, or anything that doesn't need Redis-scale throughput, JobFlow gets you a reliable job system with one less thing to operate.

---

## Feature Matrix

**Core execution**
- ⚛️ Atomic job claiming via `FOR UPDATE SKIP LOCKED` — no duplicate execution, ever, at any worker count
- 🕒 Job types: **Immediate · Delayed · Scheduled (cron) · Batch**
- 🔁 Configurable retry policies — fixed, linear, or **exponential backoff with jitter**
- 💀 Dead Letter Queue for jobs that exhaust their retry budget, with **AI-generated root-cause summaries** (Gemini)
- ❤️ Heartbeat-driven worker health checks — a crashed worker's in-flight jobs are automatically reclaimed
- 🚦 Per-queue priority and concurrency limits

**Dashboard & observability**
- 📊 Live analytics: success rate, p50/p95/p99 latency, throughput over time
- 🔌 Real-time updates over WebSockets (with REST polling as fallback)
- 🧭 Job Explorer with queue/status filtering and search
- ♻️ One-click replay for dead-lettered jobs
- 👥 Organization & role-based access (admin / member)

**Engineering**
- 🧩 npm-workspace monorepo — `api`, `worker`, and `dashboard` share types end-to-end
- 🐳 Docker Compose for one-command local infrastructure
- 🧪 Integration test suite proving concurrency safety, not just unit-level correctness

---

## Screenshots

| | |
|---|---|
| **Sign In** | **Overview** |
| ![Sign in](./docs/screenshots/login.png) | ![Overview](./docs/screenshots/overview.png) |
| **Queues** | **Job Explorer** |
| ![Queues](./docs/screenshots/queues.png) | ![Job Explorer](./docs/screenshots/job-explorer.png) |
| **Workers** | **Scheduled Jobs** |
| ![Workers](./docs/screenshots/workers.png) | ![Scheduled](./docs/screenshots/scheduled.png) |
| **Dead Letter Queue** | **Analytics** |
| ![Dead Letter Queue](./docs/screenshots/dead-letter.png) | ![Analytics](./docs/screenshots/analytics.png) |

> Full-size screenshots and a detailed walkthrough are in [`JobFlow_Architecture_and_Design.docx`](./JobFlow_Architecture_and_Design.docx).

---

## Architecture

Three independently scalable domains, sharing no local state — everything is coordinated through PostgreSQL and WebSockets:

```text
                         [ CLIENT BROWSER ]
                                │
                     (HTTP REST + WebSocket)
                                │
 ┌──────────────────────────────▼──────────────────────────────┐
 │                  DASHBOARD (Vite + React)                    │
 │  Metric Aggregation · Queue Controls · Job Logs               │
 │  Dead Letter Recovery · Worker Monitoring · Real-time Updates  │
 └──────────────────────────────┬──────────────────────────────┘
                                │
 ┌──────────────────────────────▼──────────────────────────────┐
 │                    API SERVER (Fastify)                       │
 │  REST Controllers · Authentication · WebSocket Pub/Sub         │
 │  Project/Queue Routing · Drizzle ORM Queries · Cron Scheduler   │
 └──────────────────────────────┬──────────────────────────────┘
                                │
 ┌──────────────────────────────▼──────────────────────────────┐
 │                       POSTGRESQL (Core)                       │
 │  Transactional Job States · FOR UPDATE SKIP LOCKED locking      │
 │  GIN-indexed JSONB payloads · FK integrity across 14 tables     │
 └──────────────────────────────▲──────────────────────────────┘
                                │
 ┌──────────────────────────────┴──────────────────────────────┐
 │                     WORKER FLEET (Node.js)                    │
 │   ┌───────────┐   ┌───────────┐   ┌───────────┐              │
 │   │ Worker 1  │   │ Worker 2  │   │ Worker N  │   ...         │
 │   │ Heartbeat │   │ Atomic    │   │ Retry     │              │
 │   │ Executor  │   │ Pull      │   │ Logic     │              │
 │   └───────────┘   └───────────┘   └───────────┘              │
 └───────────────────────────────────────────────────────────────┘
```

Because coordination happens entirely in Postgres, you can scale horizontally by simply starting more `worker` processes or more `api` instances — there's no shared in-memory state to worry about.

---

## Entity-Relationship Model

```text
 ┌────────────────┐     ┌───────────────────┐    ┌────────────────────┐
 │ ORGANIZATIONS  │─1:N│      PROJECTS      │─1:N│   RETRY_POLICIES   │
 │────────────────│     │───────────────────│    │────────────────────│
 │ id (UUID)      │     │ id (UUID)         │    │ id                 │
 │ name           │     │ org_id (FK)       │    │ project_id (FK)    │
 │ slug           │     │ api_key           │    │ strategy           │
 └────────────────┘     └───────────────────┘    │ max_attempts       │
         │1                      │1              └────────────────────┘
         │N                      │N
 ┌────────────────┐     ┌───────────────────┐
 │  ORG_MEMBERS   │     │       QUEUES      │
 │────────────────│     │───────────────────│
 │ user_id (FK)   │     │ id (UUID)         │
 │ org_id (FK)    │     │ project_id (FK)   │
 │ role           │     │ priority          │
 └────────────────┘     │ concurrency_limit │
                        │ retry_policy_id   │
                        └───────────────────┘
                                  │1
                                  │N
 ┌────────────────┐     ┌───────────────────┐    ┌────────────────────┐
 │    WORKERS     │1  N │        JOBS       │1  N│   JOB_EXECUTIONS   │
 │────────────────│─────│───────────────────│────│────────────────────│
 │ id (UUID)      │     │ id (UUID)         │    │ id (UUID)          │
 │ project_id (FK)│     │ queue_id (FK)     │    │ job_id (FK)        │
 │ hostname       │     │ worker_id (FK)    │    │ attempt_number     │
 │ status         │     │ status            │    │ status             │
 │ last_heartbeat │     │ payload (JSONB)   │    │ error_stack        │
 └────────────────┘     │ run_at            │    └────────────────────┘
                        │ result / error    │
                        └───────────────────┘
                                  │1
                                  │1
                        ┌───────────────────┐
                        │ DEAD_LETTER_QUEUE │
                        │───────────────────│
                        │ id (UUID)         │
                        │ job_id (FK)       │
                        │ reason            │
                        │ ai_summary        │
                        └───────────────────┘
```

14 tables total, fully normalized, with foreign keys enforcing that every job, execution, and dead-letter entry traces back to a project your users actually own.

---

## Repository Structure

This is an **npm-workspace monorepo** — three deployable packages sharing one dependency tree and one set of TypeScript types.

```text
Distributed-Job-Scheduler/
├── packages/
│   ├── api/                        # Fastify REST API + WebSocket server
│   │   ├── src/                    # Route handlers, auth, scheduler loop
│   │   ├── drizzle.config.ts       # Drizzle ORM schema/migration config
│   │   ├── test.js                 # API integration tests
│   │   ├── package.json
│   │   └── tsconfig.json
│   │
│   ├── dashboard/                  # React + Vite operator dashboard
│   │   ├── src/                    # Pages, components, hooks, API client
│   │   ├── dist/                   # Production build output (generated)
│   │   ├── index.html
│   │   ├── vite.config.ts
│   │   ├── package.json
│   │   ├── tsconfig.json
│   │   └── tsconfig.node.json
│   │
│   └── worker/                     # Standalone worker process
│       ├── src/                    # Poller, executor, heartbeat manager
│       ├── package.json
│       └── tsconfig.json
│
├── docker-compose.yml              # Postgres + API + Worker + Dashboard, one command
├── generate_docx.js                # Builds the engineering document from source
├── JobFlow_Architecture_and_Design.docx   # Full architecture & design write-up
├── .env.example                    # Environment variable template (copy to .env)
├── package.json                    # Root workspace manifest
├── package-lock.json
└── README.md
```

> **Note:** `node_modules/`, `.env`, `packages/dashboard/dist/`, and editor lock files (e.g. `~$*.docx`) are intentionally excluded from version control — see [`.gitignore`](./.gitignore).

---

## Getting Started

### Prerequisites

| Requirement | Version |
|---|---|
| Node.js | 20+ |
| PostgreSQL | 15+ (local install or Docker) |
| npm | 9+ (required for workspace support) |

### 1. Clone & configure

```bash
git clone https://github.com/brardilraj/Distributed-Job-Scheduler.git
cd Distributed-Job-Scheduler
cp .env.example .env
```

Fill in `.env` with your own values (see [Environment Variables](#environment-variables) below). **Never commit your real `.env`.**

### 2. Install & bootstrap the database

```bash
npm install           # installs dependencies across api, worker, and dashboard
npm run db:push       # pushes the Drizzle ORM schema to PostgreSQL
npm run db:seed       # seeds demo credentials and a starter project/queue
```

### 3. Start everything

```bash
npm run dev
```

You should see:

```text
[dev:api]        🚀 API Server running at http://0.0.0.0:3001
[dev:dashboard]  ➜  Local: http://localhost:5173/
[dev:worker]     🔧 Worker registered (PID: 14205)
```

Open **http://localhost:5173** and sign in with the seeded demo account:

```
Email:    demo@jobflow.dev
Password: Jf#Demo2024!
```

### Prefer Docker?

```bash
docker compose up -d
```

Spins up PostgreSQL, the API, one worker, and the dashboard together.

---

## Environment Variables

Set these in `.env` at the project root — shared across all three packages:

| Variable | Description |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string, e.g. `postgresql://postgres:postgres@localhost:5432/jobflow` |
| `JWT_SECRET` | Signing secret for auth tokens — use a long random string in production |
| `GEMINI_API_KEY` | *(Optional)* Google Gemini key, used for AI-generated Dead Letter Queue failure summaries |
| `PORT` | API server port (default `3001`) |
| `VITE_API_URL` | API base URL the dashboard talks to (default `http://localhost:3001`) |

---

## Running the Cluster

Each package can also run independently, which is useful when developing or debugging one layer at a time:

```bash
npm run dev:api        # API server        → http://localhost:3001
npm run dev:dashboard   # Dashboard          → http://localhost:5173
npm run dev:worker      # A single worker instance
```

To simulate a multi-worker fleet (and see sharding / concurrency in action), start several worker instances against the same database:

```bash
npm run dev:worker -- --name worker-a --concurrency 4
npm run dev:worker -- --name worker-b --concurrency 4
```

---

## REST API Reference

All endpoints except `/auth/*` require a Bearer token:

```
Authorization: Bearer <token>
```

### Create an immediate job

```bash
POST /api/queues/:queueId/jobs
```

```json
{
  "name": "http-request",
  "payload": { "url": "https://api.example.com", "method": "POST" },
  "priority": 2
}
```

```jsonc
// 201 Created
{ "id": "job-uuid", "status": "queued", "runAt": "2024-01-01T12:00:00.000Z" }
```

### Create a delayed job

```bash
POST /api/queues/:queueId/jobs/delayed
```

```json
{
  "name": "send-reminder",
  "payload": { "userId": "123" },
  "delayMs": 86400000
}
```

### Create a batch of jobs

```bash
POST /api/queues/:queueId/jobs/batch
```

```json
{
  "jobs": [
    { "name": "email", "payload": { "to": "a@b.com" } },
    { "name": "email", "payload": { "to": "c@d.com" } }
  ]
}
```

### Get an AI-generated Dead Letter Queue summary

```bash
GET /api/dlq/:dlqId/ai-summary
```

```jsonc
// 200 OK
{
  "summary": "The request failed with a 401 Unauthorized — the webhook payload is missing a valid API key in the headers.",
  "cached": false
}
```

### Example with curl

```bash
curl -X POST http://localhost:3001/api/queues/{queueId}/jobs \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{ "name": "http-request", "payload": { "method": "POST", "url": "https://api.example.com/webhook" } }'
```

---

## Job Lifecycle

```text
   queued ──► claimed ──► running ──► completed
      │                       │
      │                       ▼
      │                    failed ──► scheduled (retry, backoff)
      │                       │            │
      ▼                       ▼            └──► claimed (next attempt)
  cancelled                 dead (Dead Letter Queue, after max retries)
```

- **queued** — waiting to be picked up
- **claimed** — atomically locked by a worker (`FOR UPDATE SKIP LOCKED`), not yet running
- **running** — actively executing
- **completed** — finished successfully
- **failed → scheduled** — errored, retry scheduled per the queue's backoff policy
- **dead** — retry budget exhausted; lands in the Dead Letter Queue for inspection/replay
- **cancelled** — manually cancelled before execution

---

## Design Decisions & Trade-offs

<details>
<summary><strong>1. PostgreSQL vs. Redis for queue storage</strong></summary>

We use `SELECT ... FOR UPDATE SKIP LOCKED` instead of an external broker.

- **Advantage:** zero added infrastructure, ACID durability, and jobs stay foreign-keyed to real application data — so you can write plain SQL for throughput and latency analytics.
- **Trade-off:** lower raw throughput than an in-memory broker (~5k–10k jobs/sec vs. 50k+ for Redis) — a fine trade for the durability and simplicity gained in most B2B workloads.
</details>

<details>
<summary><strong>2. Monorepo (npm workspaces) vs. microservices</strong></summary>

`api`, `worker`, and `dashboard` live in one repository.

- **Advantage:** a schema change in the API instantly updates types in the worker and dashboard — no cross-repo publishing dance.
- **Trade-off:** a small learning curve for workspace commands, and CI/CD benefits from a build-cache tool like Turborepo as the codebase grows.
</details>

<details>
<summary><strong>3. Heartbeat-driven worker health checks</strong></summary>

Workers ping the database with CPU/memory stats every 5 seconds rather than holding persistent connections.

- **Advantage:** resilient to network partitions — if a worker crashes or its pod is evicted, the API notices the stale heartbeat (>30s) and re-queues its jobs automatically.
- **Trade-off:** constant write pressure on the heartbeat table, mitigated with aggressive autovacuum settings and a 24-hour retention window.
</details>

<details>
<summary><strong>4. Hybrid REST + WebSockets on the dashboard</strong></summary>

Initial page loads are REST; live progression is pushed over WebSockets.

- **Advantage:** instant UI updates as jobs move through `queued → running → completed`, without hammering the API with second-by-second polling.
- **Trade-off:** WebSockets need sticky sessions or a pub/sub backplane (e.g. Postgres `LISTEN/NOTIFY`) once the API scales past one instance.
</details>

---

## Testing

Because this is a distributed system, the test suite leans on **live-database integration tests**, not just unit tests:

| Suite | Proves |
|---|---|
| **Atomic Claiming** | 50 concurrent workers pulling from a 100-job queue never claim the same job twice |
| **Stale Worker Recovery** | A worker with a heartbeat >5 minutes old has its in-flight jobs automatically re-queued |
| **Exponential Backoff** | Failed jobs are rescheduled with delays that grow exactly as configured (e.g. `1s → 2s → 4s`) |

```bash
npm test
```

---

## Roadmap

- [ ] Multi-region worker affinity / queue sharding
- [ ] Webhook-based job completion callbacks
- [ ] Per-organization usage & billing metrics
- [ ] Pluggable job-handler SDK for external services

---

## Contributing

Issues, feature requests, and pull requests are welcome. If you're adding a feature, please include or update the relevant integration test — this project's guarantees are only as good as its test coverage.

## License

Licensed under the **MIT License**.

---

<div align="center">
<sub>Built for reliability first. If it can't survive a worker crashing mid-job, it doesn't ship.</sub>
</div>
