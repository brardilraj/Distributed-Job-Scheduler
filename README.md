<div align="center">
  <img src="https://raw.githubusercontent.com/tandpfun/skill-icons/main/icons/NodeJS-Dark.svg" height="40" alt="NodeJS" />
  <img src="https://raw.githubusercontent.com/tandpfun/skill-icons/main/icons/TypeScript.svg" height="40" alt="TypeScript" />
  <img src="https://raw.githubusercontent.com/tandpfun/skill-icons/main/icons/PostgreSQL-Dark.svg" height="40" alt="PostgreSQL" />
  <img src="https://raw.githubusercontent.com/tandpfun/skill-icons/main/icons/React-Dark.svg" height="40" alt="React" />
  <img src="https://raw.githubusercontent.com/tandpfun/skill-icons/main/icons/Vite-Dark.svg" height="40" alt="Vite" />
</div>

<h1 align="center">JobFlow — Distributed Job Scheduler</h1>

<p align="center">
  <strong>A production-grade, distributed job scheduling platform built for reliability, scalability, and high performance.</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Node.js-20+-success" alt="Node.js 20+">
  <img src="https://img.shields.io/badge/Database-PostgreSQL-blue" alt="PostgreSQL">
  <img src="https://img.shields.io/badge/Architecture-Distributed-purple" alt="Distributed Architecture">
  <img src="https://img.shields.io/badge/License-MIT-green" alt="License">
</p>

---

**JobFlow** is a complete, enterprise-ready background job processing system designed specifically for the Node.js ecosystem. Rather than relying on heavy dependencies like Redis or RabbitMQ, it leverages native **PostgreSQL** with advanced row-level locking (`SELECT FOR UPDATE SKIP LOCKED`) to provide zero-dependency, guaranteed at-least-once execution.

## 🚀 Key Capabilities

- **Atomicity & Concurrency:** Rock-solid concurrency via native PostgreSQL advisory locks. No duplicate executions across any number of workers.
- **SaaS-Ready Dashboard:** A custom-built, vibrant React/Vite UI with real-time WebSocket updates, analytics, and queue monitoring.
- **Advanced Job Lifecycles:** Support for **Immediate**, **Delayed**, **Scheduled (Cron)**, and **Batch** jobs.
- **Resilience:** Configurable retry policies (exponential backoff with jitter), stale worker detection, and graceful recovery.
- **Dead Letter Queue (DLQ):** Automatic failure routing with AI-powered root-cause analysis.
- **Monorepo Architecture:** Cleanly separated into `api`, `worker`, and `dashboard` packages using Turborepo/npm workspaces.

---

## 🎨 Dashboard Preview

> **Note:** Add your actual screenshot files to a `/docs` or `/assets` folder before publishing!

| Dashboard Overview | Job Explorer |
| :---: | :---: |
| *(Replace with an image of your dashboard)*<br/>`![Overview](./assets/overview.png)` | *(Replace with an image of the job explorer)*<br/>`![Job Explorer](./assets/explorer.png)` |

---

## 🏗️ Architecture

JobFlow is composed of three independently scalable components:

```text
┌─────────────────────────────────────────────────────────┐
│  Dashboard (React + Vite)          :5173                │
│  ├── Overview / Metrics & Real-time WebSockets          │
│  ├── Queue & Worker Management                          │
│  ├── Job Explorer + Detail View                         │
│  └── Dead Letter Queue Analysis                         │
├─────────────────────────────────────────────────────────┤
│  API (Fastify + Drizzle ORM)       :3001                │
│  ├── REST API (auth, queues, jobs, workers, dlq)        │
│  ├── WebSocket Server (Live UI Updates)                 │
│  └── Background Scheduler (node-cron polling)           │
├─────────────────────────────────────────────────────────┤
│  Worker Node(s)                                         │
│  ├── Poller (Atomic PostgreSQL SELECT FOR UPDATE)       │
│  ├── Executor (Custom Handlers, e.g., HTTP Webhooks)    │
│  └── Heartbeat Manager (Dead worker detection)          │
├─────────────────────────────────────────────────────────┤
│  PostgreSQL                        :5432                │
│  ├── 14-table relational schema + GIN indexes           │
│  └── Transactional concurrency                          │
└─────────────────────────────────────────────────────────┘
```

---

## 💻 Tech Stack

- **Backend:** Node.js, TypeScript, [Fastify](https://fastify.dev/) (High performance API), [Drizzle ORM](https://orm.drizzle.team/) (Type-safe SQL query builder).
- **Frontend:** React 18, [Vite](https://vitejs.dev/), CSS Modules (Custom Design System with Plus Jakarta Sans), Recharts.
- **Database:** PostgreSQL (Core storage & concurrency management).
- **AI:** Google Gemini Integration (for DLQ stack trace analysis).

---

## 🚦 Getting Started

### 1. Prerequisites
- Node.js 20+
- PostgreSQL database (or Docker to run one)
- npm 9+ (for workspaces)

### 2. Environment Setup
Copy `.env.example` to `.env` in the project root. The default values are designed to work out-of-the-box for local development.

```bash
# Example .env configuration
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/jobflow
JWT_SECRET=super_secret_key_change_in_production
# Optional: Add Gemini API key for AI Failure Analysis
GEMINI_API_KEY=your_key_here
```

### 3. Install & Database Initialization
Install dependencies across all workspaces, then push the schema and seed data.

```bash
npm install
npm run db:push
npm run db:seed
```

### 4. Start the Cluster
You can boot the API, the Dashboard, and a local Worker concurrently:

```bash
npm run dev
```

Alternatively, run them individually:
```bash
npm run dev:api        # API server on :3001
npm run dev:dashboard  # Dashboard on :5173
npm run dev:worker     # Starts a worker instance
```

### 5. Access the Dashboard
Open **[http://localhost:5173](http://localhost:5173)** in your browser.

**Demo Credentials:**
- Email: `demo@jobflow.dev`
- Password: `Jf#Demo2024!`

---

## 🧠 Key Design Decisions

### Atomic Job Claiming (PostgreSQL)
We bypass external dependencies (like Redis) by utilizing Postgres's `FOR UPDATE SKIP LOCKED`. This allows hundreds of workers to poll the same database table concurrently without blocking or duplicating executions.

```sql
UPDATE jobs SET status='claimed', worker_id=$1
FROM (
  SELECT id FROM jobs 
  WHERE status='queued' AND run_at <= NOW()
  ORDER BY priority ASC, run_at ASC 
  LIMIT 1
  FOR UPDATE SKIP LOCKED
)
RETURNING jobs.*
```

### Resiliency & Backoff
Jobs failing execution are subjected to configurable retry policies. The default uses exponential backoff with ±50% jitter to prevent "thundering herd" scenarios:
`Attempt 1 -> 500ms | Attempt 2 -> 1s | Attempt 3 -> 2s ... (capped at 60s)`

### Worker Fleet Health
Workers ping the API with heartbeats every 5 seconds. If a worker process crashes, the API detects the stale heartbeat (no ping for > 30s) and automatically re-queues any jobs that were actively running on that node.

---

## 🌐 API Quick Reference

JobFlow exposes a full REST API for programmatic queue interaction. *(Include your Bearer token in headers)*.

**Create a Standard Job:**
```bash
curl -X POST http://localhost:3001/api/queues/{queueId}/jobs \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{ 
    "name": "http-request", 
    "payload": { "method": "POST", "url": "https://api.example.com/webhook" } 
  }'
```

**Create a Delayed Job:**
```bash
curl -X POST http://localhost:3001/api/queues/{queueId}/jobs/delayed \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{ 
    "name": "cleanup-task", 
    "payload": {}, 
    "delayMs": 3600000 
  }'
```

---

## 🤝 Contributing
Contributions, issues, and feature requests are welcome!

## 📝 License
This project is licensed under the MIT License.
