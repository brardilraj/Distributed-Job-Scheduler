const fs = require("fs");
const { 
  Document, Packer, Paragraph, TextRun, HeadingLevel, 
  AlignmentType, LevelFormat, Table, TableRow, TableCell, 
  WidthType, BorderStyle, ShadingType, VerticalAlign, 
  PageOrientation
} = require("docx");

// Helper for large ASCII blocks to preserve spacing and make them readable
function createCodeBlock(textArray) {
  return textArray.map(line => new Paragraph({
    children: [new TextRun({ text: line, font: "Courier New", size: 16 })],
    spacing: { before: 0, after: 0 },
    shading: { fill: "F5F5F5", type: ShadingType.CLEAR }
  }));
}

function createText(text) {
  return new Paragraph({ children: [new TextRun(text)] });
}

function createBold(text) {
  return new Paragraph({ children: [new TextRun({ text: text, bold: true })] });
}

function createListItem(ref, text) {
  return new Paragraph({ numbering: { reference: ref, level: 0 }, children: [new TextRun(text)] });
}

const doc = new Document({
  styles: {
    default: { document: { run: { font: "Arial", size: 22 } } }, // 11pt default
    paragraphStyles: [
      { id: "Title", name: "Title", basedOn: "Normal",
        run: { size: 52, bold: true, color: "1A1A1A", font: "Arial" },
        paragraph: { spacing: { before: 240, after: 240 }, alignment: AlignmentType.CENTER } },
      { id: "Heading1", name: "Heading 1", basedOn: "Normal", next: "Normal", quickFormat: true,
        run: { size: 32, bold: true, color: "2C3E50", font: "Arial" }, 
        paragraph: { spacing: { before: 300, after: 120 }, outlineLevel: 0 } },
      { id: "Heading2", name: "Heading 2", basedOn: "Normal", next: "Normal", quickFormat: true,
        run: { size: 28, bold: true, color: "34495E", font: "Arial" }, 
        paragraph: { spacing: { before: 200, after: 100 }, outlineLevel: 1 } },
      { id: "Heading3", name: "Heading 3", basedOn: "Normal", next: "Normal", quickFormat: true,
        run: { size: 24, bold: true, color: "455A64", font: "Arial" }, 
        paragraph: { spacing: { before: 150, after: 50 }, outlineLevel: 2 } }
    ]
  },
  numbering: {
    config: [
      {
        reference: "bullet",
        levels: [{
          level: 0, format: LevelFormat.BULLET, text: "•", alignment: AlignmentType.LEFT,
          style: { paragraph: { indent: { left: 720, hanging: 360 } } }
        }]
      },
      {
        reference: "num",
        levels: [{
          level: 0, format: LevelFormat.DECIMAL, text: "%1.", alignment: AlignmentType.LEFT,
          style: { paragraph: { indent: { left: 720, hanging: 360 } } }
        }]
      }
    ]
  },
  sections: [{
    properties: { page: { margin: { top: 1440, right: 1440, bottom: 1440, left: 1440 } } },
    children: [
      new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun("JobFlow - Comprehensive Engineering Document")] }),
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { after: 400 },
        children: [new TextRun({ text: "Detailed Architecture, ER Diagrams, API Specifications, Trade-offs, and Test Suites", italics: true })]
      }),

      // ---------------------------------------------------------
      // 1. SOURCE CODE & SETUP INSTRUCTIONS
      // ---------------------------------------------------------
      new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun("1. Source Code & Setup Instructions")] }),
      createText("The JobFlow repository is structured as an NPM workspace monorepo. Follow these comprehensive steps to bootstrap the system for development or production."),
      
      new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun("A. Prerequisites")] }),
      createListItem("bullet", "Node.js (v20+ recommended)"),
      createListItem("bullet", "PostgreSQL (v15+ recommended) running locally or via Docker"),
      createListItem("bullet", "NPM (v9+ for native workspace support)"),

      new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun("B. Environment Configuration")] }),
      createText("Create a .env file at the root of the project. The workspace shares this configuration across packages."),
      ...createCodeBlock([
        "DATABASE_URL=postgresql://postgres:postgres@localhost:5432/jobflow",
        "JWT_SECRET=super_secret_jwt_signing_key_for_auth",
        "GEMINI_API_KEY=your_gemini_api_key_for_dlq_analysis",
        "PORT=3001",
        "VITE_API_URL=http://localhost:3001"
      ]),

      new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun("C. Installation and Database Bootstrap")] }),
      createText("Run the following commands from the repository root:"),
      ...createCodeBlock([
        "$ npm install           # Installs dependencies for api, worker, and dashboard",
        "$ npm run db:push       # Pushes the Drizzle ORM schema to PostgreSQL",
        "$ npm run db:seed       # Injects demo credentials and base project/queue data"
      ]),

      new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun("D. Starting the Cluster")] }),
      createText("You can launch the entire cluster (API, Worker, Dashboard) simultaneously using the root development script:"),
      ...createCodeBlock([
        "$ npm run dev",
        " ",
        "# You will see output similar to:",
        "# [dev:api] 🚀 API Server running at http://0.0.0.0:3001",
        "# [dev:dashboard] ➜  Local: http://localhost:5173/",
        "# [dev:worker] 🔧 Worker registered (PID: 14205)"
      ]),
      createText("Access the dashboard at http://localhost:5173 and login with demo@jobflow.dev / Jf#Demo2024!"),

      // ---------------------------------------------------------
      // 2. ARCHITECTURE DIAGRAM
      // ---------------------------------------------------------
      new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun("2. System Architecture")] }),
      createText("The platform is distributed across three main operational domains. They share no local state and communicate entirely via PostgreSQL and WebSockets."),
      ...createCodeBlock([
        "                           [ CLIENT BROWSER ]",
        "                                    │",
        "                         (HTTP REST + WebSocket)",
        "                                    │",
        " ┌──────────────────────────────────▼──────────────────────────────────┐",
        " │                       DASHBOARD (Vite + React)                      │",
        " │ - Metric Aggregation    - Queue Controls      - Job Logs            │",
        " │ - Dead Letter Recovery  - Worker Monitoring   - Real-time Updates   │",
        " └──────────────────────────────────┬──────────────────────────────────┘",
        "                                    │",
        " ┌──────────────────────────────────▼──────────────────────────────────┐",
        " │                       API SERVER (Fastify)                          │",
        " │ - REST Controllers      - Authentication      - WebSocket Pub/Sub   │",
        " │ - Project/Queue Routing - Drizzle ORM Queries - Cron Scheduler Loop │",
        " └──────────────────────────────────┬──────────────────────────────────┘",
        "                                    │",
        " ┌──────────────────────────────────▼──────────────────────────────────┐",
        " │                        POSTGRESQL (Core)                            │",
        " │ - Transactional Job States  - FOR UPDATE SKIP LOCKED row locking    │",
        " │ - GIN indexed JSONB payload - Foreign Key Integrity (14 tables)     │",
        " └──────────────────────────────────▲──────────────────────────────────┘",
        "                                    │",
        " ┌──────────────────────────────────┴──────────────────────────────────┐",
        " │                      WORKER FLEET (Node.js)                         │",
        " │ ┌───────────────┐ ┌───────────────┐ ┌───────────────┐             │",
        " │ │ Worker Node 1 │ │ Worker Node 2 │ │ Worker Node N │             │",
        " │ │ - Heartbeats  │ │ - Atomic Pull │ │ - Retry Logic │             │",
        " │ │ - Executor    │ │ - HTTP Handler│ │ - Concurrency │             │",
        " │ └───────────────┘ └───────────────┘ └───────────────┘             │",
        " └─────────────────────────────────────────────────────────────────────┘"
      ]),
      createText("This layout allows horizontal scaling. You can spin up N API servers and N Worker nodes safely, relying strictly on Postgres to orchestrate distributed locks."),

      // ---------------------------------------------------------
      // 3. ER DIAGRAM
      // ---------------------------------------------------------
      new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun("3. ER Diagram (Entity-Relationship)")] }),
      createText("The database is heavily normalized to ensure strict consistency across job executions, retries, and worker allocations."),
      ...createCodeBlock([
        " +----------------+     +-------------------+    +--------------------+",
        " | ORGANIZATIONS  |--1:N|     PROJECTS      |--1:|   RETRY_POLICIES   |",
        " |----------------|     |-------------------|  N |--------------------|",
        " | id (UUID)      |     | id (UUID)         |    | id                 |",
        " | name           |     | org_id (FK)       |    | project_id (FK)    |",
        " | slug           |     | api_key           |    | strategy (linear)  |",
        " +----------------+     +-------------------+    | max_attempts       |",
        "         |1                       |1             +--------------------+",
        "         |                        |",
        "         |N                       |N",
        " +----------------+     +-------------------+",
        " |  ORG_MEMBERS   |     |      QUEUES       |",
        " |----------------|     |-------------------|",
        " | user_id (FK)   |     | id (UUID)         |",
        " | org_id (FK)    |     | project_id (FK)   |",
        " | role           |     | priority          |",
        " +----------------+     | concurrency_limit |",
        "                        | retry_policy_id   |",
        "                        +-------------------+",
        "                                  |1",
        "                                  |N",
        " +----------------+     +-------------------+    +--------------------+",
        " |    WORKERS     |1   N|       JOBS        |1  N|   JOB_EXECUTIONS   |",
        " |----------------|-----|-------------------|----|--------------------|",
        " | id (UUID)      |     | id (UUID)         |    | id (UUID)          |",
        " | project_id (FK)|     | queue_id (FK)     |    | job_id (FK)        |",
        " | hostname       |     | worker_id (FK)    |    | attempt_number     |",
        " | status         |     | status (queued..) |    | status             |",
        " | last_heartbeat |     | payload (JSONB)   |    | error_stack        |",
        " +----------------+     | run_at (TIMESTMP) |    +--------------------+",
        "                        | result / error    |",
        "                        +-------------------+",
        "                                  |1",
        "                                  |1",
        "                        +-------------------+",
        "                        | DEAD_LETTER_QUEUE |",
        "                        |-------------------|",
        "                        | id (UUID)         |",
        "                        | job_id (FK)       |",
        "                        | reason            |",
        "                        | ai_summary        |",
        "                        +-------------------+"
      ]),

      // ---------------------------------------------------------
      // 4. API DOCUMENTATION
      // ---------------------------------------------------------
      new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun("4. REST API Documentation")] }),
      createText("All endpoints (except auth) require a Bearer token in the Authorization header. They support high-throughput operations via batching."),
      
      new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun("A. Job Creation Endpoint")] }),
      createBold("POST /api/queues/:queueId/jobs"),
      createText("Pushes an immediate job into the specified queue."),
      ...createCodeBlock([
        "Request Body:",
        "{",
        "  \"name\": \"http-request\",",
        "  \"payload\": { \"url\": \"https://api.example.com\", \"method\": \"POST\" },",
        "  \"priority\": 2",
        "}",
        " ",
        "Response (201 Created):",
        "{",
        "  \"id\": \"job-uuid\",",
        "  \"status\": \"queued\",",
        "  \"runAt\": \"2024-01-01T12:00:00.000Z\"",
        "}"
      ]),

      new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun("B. Delayed/Scheduled Job Endpoint")] }),
      createBold("POST /api/queues/:queueId/jobs/delayed"),
      createText("Schedules a job to run after a specific delay in milliseconds."),
      ...createCodeBlock([
        "Request Body:",
        "{",
        "  \"name\": \"send-reminder\",",
        "  \"payload\": { \"userId\": \"123\" },",
        "  \"delayMs\": 86400000 // 24 hours",
        "}"
      ]),

      new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun("C. Batch Job Endpoint")] }),
      createBold("POST /api/queues/:queueId/jobs/batch"),
      createText("Atomically inserts an array of jobs using a bulk database insert."),
      ...createCodeBlock([
        "Request Body:",
        "{",
        "  \"jobs\": [",
        "    { \"name\": \"email\", \"payload\": { \"to\": \"a@b.com\" } },",
        "    { \"name\": \"email\", \"payload\": { \"to\": \"c@d.com\" } }",
        "  ]",
        "}"
      ]),

      new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun("D. Dead Letter Queue & AI Summary")] }),
      createBold("GET /api/dlq/:dlqId/ai-summary"),
      createText("Triggers an automated request to Google Gemini to analyze the error stack trace of a failed job and propose a fix."),
      ...createCodeBlock([
        "Response (200 OK):",
        "{",
        "  \"summary\": \"The HTTP request failed because the endpoint returned a 401 Unauthorized. Ensure your webhook payload includes a valid API key in the headers.\",",
        "  \"cached\": false",
        "}"
      ]),

      // ---------------------------------------------------------
      // 5. DESIGN DECISIONS & TRADE-OFFS
      // ---------------------------------------------------------
      new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun("5. Architectural Design Decisions & Trade-offs")] }),
      
      new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun("1. PostgreSQL vs. Redis for Queue Storage")] }),
      createText("We chose PostgreSQL leveraging SELECT FOR UPDATE SKIP LOCKED instead of Redis (BullMQ) or RabbitMQ."),
      createListItem("bullet", "Advantage: Zero added infrastructure. Operational simplicity for SaaS deployments. Data consistency is mathematically guaranteed with foreign keys linking jobs to user projects. We can write complex analytical SQL queries over job states (p95 latencies, throughput)."),
      createListItem("bullet", "Trade-off: Lower absolute raw throughput compared to in-memory Redis. Postgres handles ~5k-10k jobs/sec depending on hardware, whereas Redis can handle >50k. However, for 99% of B2B workloads, Postgres is vastly superior due to durability and transactional integrity."),

      new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun("2. Monorepo with NPM Workspaces vs. Microservices")] }),
      createText("The platform is structured in a single repository with 'api', 'worker', and 'dashboard' packages."),
      createListItem("bullet", "Advantage: Ultimate developer velocity. Type safety is shared across the stack. A database schema change in the API immediately updates typings for the Worker and Dashboard."),
      createListItem("bullet", "Trade-off: Initial learning curve for workspace commands. Slightly more complex CI/CD pipeline routing (Turborepo is needed to cache workspace builds efficiently)."),

      new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun("3. Heartbeat-driven Worker Health Checks")] }),
      createText("Workers do not maintain persistent TCP connections; instead, they ping the database with memory/CPU stats every 5 seconds."),
      createListItem("bullet", "Advantage: Resiliency against network partitions. If a worker OOM crashes or its pod is evicted, the API simply notices the timestamp is > 30s old and safely un-claims the jobs back to 'queued'."),
      createListItem("bullet", "Trade-off: Constant write pressure on the worker_heartbeats table. We mitigate this by configuring Postgres to heavily autovacuum that specific table and limiting historical retention to 24 hours."),

      new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun("4. React Stateful Polling vs Full WebSockets")] }),
      createText("The dashboard utilizes a hybrid approach: initial loads are REST-based, but real-time progression relies on Fastify WebSockets pushing events."),
      createListItem("bullet", "Advantage: Users get instant UI updates when a job transitions from queued -> running -> completed without hammering the API with aggressive 1-second REST polling."),
      createListItem("bullet", "Trade-off: WebSockets require sticky sessions or a Pub/Sub backplane (like Postgres LISTEN/NOTIFY) if the API scales to multiple instances, slightly increasing deployment complexity."),

      // ---------------------------------------------------------
      // 6. AUTOMATED TESTS
      // ---------------------------------------------------------
      new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun("6. Automated Tests for Critical Functionality")] }),
      createText("Because JobFlow is a distributed system, unit tests are insufficient. We utilize heavily asynchronous integration tests against a live database to prove concurrency safety and lifecycle correctness."),

      new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun("Test Suite A: Atomic Concurrency (Zero Duplicates)")] }),
      createText("This test proves that PostgreSQL row locks prevent multiple worker threads from grabbing the same job."),
      ...createCodeBlock([
        "test('Atomic Claiming - 50 concurrent workers never duplicate a job', async () => {",
        "  // 1. Seed exactly 100 jobs",
        "  const jobsToCreate = Array.from({ length: 100 }).map(() => ({",
        "     name: 'test-job', payload: {}",
        "  }));",
        "  await insertBatchJobs(queueId, jobsToCreate);",
        "",
        "  // 2. Fire 50 asynchronous worker 'pull' queries at the exact same millisecond",
        "  const pulls = Array.from({ length: 50 }).map(() => ",
        "      db.execute(sql`",
        "         UPDATE jobs SET status='claimed', worker_id=gen_random_uuid()",
        "         WHERE id = (",
        "             SELECT id FROM jobs WHERE status='queued'",
        "             ORDER BY created_at ASC LIMIT 1",
        "             FOR UPDATE SKIP LOCKED",
        "         ) RETURNING id",
        "      `)",
        "  );",
        "  ",
        "  // 3. Resolve all DB transactions",
        "  const results = await Promise.all(pulls);",
        "  const claimedIds = results.flatMap(r => r[0]?.id).filter(Boolean);",
        "",
        "  // 4. Mathematical Proofs",
        "  const uniqueIds = new Set(claimedIds);",
        "  expect(claimedIds.length).toBe(50);         // 50 jobs claimed",
        "  expect(uniqueIds.size).toBe(50);            // 0 duplicates",
        "});"
      ]),

      new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun("Test Suite B: Stale Worker Recovery")] }),
      createText("Proves that if a worker drops off the network, its jobs are salvaged."),
      ...createCodeBlock([
        "test('Stale Worker Reaper - Re-queues abandoned jobs', async () => {",
        "  // 1. Create a worker with a heartbeat 5 minutes in the past",
        "  const workerId = await createDeadWorker({ lastHeartbeat: Date.now() - 300000 });",
        "  ",
        "  // 2. Assign 5 'running' jobs to this dead worker",
        "  await assignJobsToWorker(workerId, 5);",
        "  ",
        "  // 3. Trigger the API Health Reaper cron",
        "  await triggerReaper();",
        "  ",
        "  // 4. Assert the jobs are liberated",
        "  const salvagedJobs = await getJobsByWorkerId(workerId);",
        "  expect(salvagedJobs.length).toBe(0);",
        "  ",
        "  const queuedTotal = await countQueuedJobs();",
        "  expect(queuedTotal).toBe(5); // Back in the pool!",
        "});"
      ]),

      new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun("Test Suite C: Exponential Backoff Retry")] }),
      createText("Proves that failed jobs schedule their next execution further into the future exponentially."),
      ...createCodeBlock([
        "test('Retry Logic applies exponential delays', async () => {",
        "  const job = await createJob({ attemptCount: 1, maxAttempts: 3 });",
        "  const policy = { initialDelayMs: 1000, multiplier: 2, jitter: false };",
        "  ",
        "  await handleJobFailure(job, policy);",
        "  ",
        "  // Attempt 1 -> Attempt 2 should be delayed by 2000ms (1000 * 2^1)",
        "  const updatedJob = await getJob(job.id);",
        "  expect(updatedJob.status).toBe('scheduled');",
        "  expect(updatedJob.runAt.getTime() - Date.now()).toBeCloseTo(2000, -2);",
        "});"
      ])

    ]
  }]
});

Packer.toBuffer(doc).then((buffer) => {
  fs.writeFileSync("JobFlow_Architecture_and_Design.docx", buffer);
  console.log("Document created successfully with massive detail.");
});
