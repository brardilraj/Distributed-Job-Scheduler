import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { and, eq, sql } from "drizzle-orm";
import { calculateDelay, errorSignature, type LogLevel, type RetryPolicy } from "@job-scheduler/shared";
import {
  apiKeyColumns,
  deadLetterQueue,
  jobExecutions,
  jobLogs,
  jobs,
  organizations,
  orgMembers,
  projects,
  queues,
  retryPolicies,
  scheduledJobs,
  users,
  workerHeartbeats,
  workers,
  type Db,
  type DbOrTx,
} from "@job-scheduler/shared/db";
import { nextCronRun } from "../services/cron";

export const DEMO_EMAIL = "demo@jobflow.dev";
export const DEMO_PASSWORD = "Jf#Demo2024!";

const POLICIES = {
  quick: { strategy: "exponential", maxAttempts: 3, initialDelayMs: 1000, maxDelayMs: 10_000, multiplier: 2, jitter: true },
  patient: { strategy: "fixed", maxAttempts: 4, initialDelayMs: 5000, maxDelayMs: 5000, multiplier: 1, jitter: false },
} satisfies Record<string, RetryPolicy & { maxAttempts: number }>;

const QUEUES = {
  billing: { description: "Invoices and payments", priority: 1, concurrencyLimit: 3, policy: "patient" },
  orders: { description: "Order sync with the shop", priority: 2, concurrencyLimit: 10, policy: "quick" },
  webhooks: { description: "Notifications to partner systems", priority: 4, concurrencyLimit: 5, policy: "quick" },
  reports: { description: "Exports and nightly reports", priority: 8, concurrencyLimit: 2, policy: "quick" },
} satisfies Record<string, { description: string; priority: number; concurrencyLimit: number; policy: keyof typeof POLICIES }>;
type QueueName = keyof typeof QUEUES;
export const DEMO_QUEUES = Object.keys(QUEUES) as QueueName[];

interface Attempt {
  error: string;
  durationMs: number;
  /** Lines the handler wrote before the attempt failed. */
  logs: [LogLevel, string, Record<string, unknown>?][];
}

interface FailureStory {
  queue: QueueName;
  name: string;
  payload: Record<string, unknown>;
  attempt: Attempt;
  /** When each job failed for good, in minutes before now. */
  minutesAgo: number[];
}

/**
 * The failures in the demo. The messages are the ones the real worker writes,
 * so new failures from a running worker match these in "similar failures".
 */
function failureStories(target: string): FailureStory[] {
  const host = new URL(target).host;
  const http = (method: string, url: string, timeoutMs: number): Attempt["logs"][number] => [
    "info",
    `Sending ${method} ${url}`,
    { timeoutMs },
  ];
  return [
    {
      // timeout
      queue: "billing",
      name: "http-request:render-invoice",
      payload: { url: `${target}/slow/20000`, method: "POST", body: { invoiceId: "inv_20418" }, timeoutMs: 1500 },
      attempt: {
        error: `HTTP request timed out after 1500ms while waiting for a response, connection was open (${host})`,
        durationMs: 1506,
        logs: [http("POST", `${target}/slow/20000`, 1500)],
      },
      minutesAgo: [38, 212, 655],
    },
    {
      // connection refused
      queue: "webhooks",
      name: "http-request:partner-shipping-update",
      payload: { url: "http://localhost:4999/hooks/shipping", method: "POST", body: { orderId: "ord_7731", status: "shipped" } },
      attempt: {
        error: "HTTP request failed: connect ECONNREFUSED 127.0.0.1:4999",
        durationMs: 6,
        logs: [http("POST", "http://localhost:4999/hooks/shipping", 30_000)],
      },
      minutesAgo: [9, 14, 21, 33, 47],
    },
    {
      // DNS failure
      queue: "webhooks",
      name: "http-request:crm-contact-sync",
      payload: { url: "http://crm.acme-internal.invalid/contacts", method: "PUT", body: { contactId: 5512 } },
      attempt: {
        error: "HTTP request failed: getaddrinfo ENOTFOUND crm.acme-internal.invalid",
        durationMs: 24,
        logs: [http("PUT", "http://crm.acme-internal.invalid/contacts", 30_000)],
      },
      minutesAgo: [96],
    },
    {
      // HTTP 500
      queue: "reports",
      name: "http-request:export-sales-report",
      payload: { url: `${target}/status/500`, method: "GET", headers: { accept: "application/json" } },
      attempt: {
        error: `HTTP 500 Internal Server Error from GET ${target}/status/500`,
        durationMs: 41,
        logs: [
          http("GET", `${target}/status/500`, 30_000),
          [
            "warn",
            "Received HTTP 500 in 39ms",
            { statusCode: 500, responseBody: '{"error":"internal_error","message":"Unhandled exception in invoice renderer"}' },
          ],
        ],
      },
      minutesAgo: [64, 410],
    },
    {
      // HTTP 401. The token is fake. It is here to show that the agent never sees it.
      queue: "orders",
      name: "http-request:sync-shop-orders",
      payload: {
        url: `${target}/status/401`,
        method: "GET",
        headers: { authorization: "Bearer demo-shop-token-expired-0424" },
      },
      attempt: {
        error: `HTTP 401 Unauthorized from GET ${target}/status/401`,
        durationMs: 18,
        logs: [
          http("GET", `${target}/status/401`, 30_000),
          [
            "warn",
            "Received HTTP 401 in 16ms",
            { statusCode: 401, responseBody: '{"error":"invalid_token","message":"The access token expired"}' },
          ],
        ],
      },
      minutesAgo: [27],
    },
    {
      // invalid payload: "uri" instead of "url"
      queue: "orders",
      name: "http-request:notify-warehouse",
      payload: { uri: `${target}/warehouse/pick-list`, method: "POST", body: { orderId: "ord_7740" } },
      attempt: {
        error: "Invalid payload: url: Invalid input: expected string, received undefined",
        durationMs: 2,
        logs: [],
      },
      minutesAgo: [140],
    },
    {
      // missing handler
      queue: "orders",
      name: "send-email:order-confirmation",
      payload: { to: "customer@example.com", template: "order-confirmation" },
      attempt: {
        error: 'No handler registered for job "send-email:order-confirmation". This worker supports: http-request',
        durationMs: 1,
        logs: [],
      },
      minutesAgo: [178, 183],
    },
  ];
}

const SUCCESSES: { queue: QueueName; name: string; path: string; typicalMs: number }[] = [
  { queue: "orders", name: "http-request:sync-order", path: "/orders", typicalMs: 45 },
  { queue: "orders", name: "http-request:reserve-stock", path: "/inventory/reserve", typicalMs: 80 },
  { queue: "webhooks", name: "http-request:partner-order-created", path: "/partners/orders", typicalMs: 120 },
  { queue: "billing", name: "http-request:capture-payment", path: "/payments/capture", typicalMs: 340 },
  { queue: "reports", name: "http-request:refresh-dashboard", path: "/reports/refresh", typicalMs: 900 },
];

/** Repeatable pseudo-random numbers, so every fresh setup shows the same demo. */
function createRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

export async function seedDemo(
  db: Db,
  options: { apiKey: string; targetUrl: string }
): Promise<{ created: boolean; projectId: string }> {
  return db.transaction(async (tx) => {
    const project = await upsertAccount(tx, options.apiKey);
    // The policy is created only by this function, so it marks a finished seed.
    const [done] = await tx
      .select({ id: retryPolicies.id })
      .from(retryPolicies)
      .where(and(eq(retryPolicies.projectId, project.id), eq(retryPolicies.name, "quick")));
    if (done) return { created: false, projectId: project.id };

    const queueIds = await createQueues(tx, project.id);
    await createHistory(tx, project.id, queueIds, options.targetUrl);
    await createLiveJobs(tx, queueIds, options.targetUrl);
    return { created: true, projectId: project.id };
  });
}

async function upsertAccount(tx: DbOrTx, apiKey: string): Promise<{ id: string }> {
  const [user] = await tx
    .insert(users)
    .values({ email: DEMO_EMAIL, passwordHash: await bcrypt.hash(DEMO_PASSWORD, 10), name: "Demo User" })
    .onConflictDoUpdate({ target: users.email, set: { updatedAt: new Date() } })
    .returning({ id: users.id });
  const [org] = await tx
    .insert(organizations)
    .values({ name: "Demo Organization", slug: "demo-org" })
    .onConflictDoUpdate({ target: organizations.slug, set: { name: "Demo Organization" } })
    .returning({ id: organizations.id });
  await tx
    .insert(orgMembers)
    .values({ orgId: org!.id, userId: user!.id, role: "owner" })
    .onConflictDoUpdate({ target: [orgMembers.orgId, orgMembers.userId], set: { role: "owner" } });
  // Setting the key on every run keeps the database and PROJECT_API_KEY in step.
  const [project] = await tx
    .insert(projects)
    .values({ orgId: org!.id, name: "Demo Project", slug: "demo-project", ...apiKeyColumns(apiKey) })
    .onConflictDoUpdate({ target: [projects.orgId, projects.slug], set: apiKeyColumns(apiKey) })
    .returning({ id: projects.id });
  return project!;
}

async function createQueues(tx: DbOrTx, projectId: string): Promise<Record<QueueName, string>> {
  const policyIds: Record<string, string> = {};
  for (const [name, policy] of Object.entries(POLICIES)) {
    const [row] = await tx.insert(retryPolicies).values({ projectId, name, ...policy }).returning({ id: retryPolicies.id });
    policyIds[name] = row!.id;
  }
  const ids = {} as Record<QueueName, string>;
  for (const name of DEMO_QUEUES) {
    const { policy, ...settings } = QUEUES[name];
    const values = { ...settings, retryPolicyId: policyIds[policy]! };
    const [row] = await tx
      .insert(queues)
      .values({ projectId, name, ...values })
      .onConflictDoUpdate({ target: [queues.projectId, queues.name], set: values })
      .returning({ id: queues.id });
    ids[name] = row!.id;
  }
  return ids;
}

async function createHistory(
  tx: DbOrTx,
  projectId: string,
  queueIds: Record<QueueName, string>,
  target: string
): Promise<void> {
  const random = createRandom(7);
  const now = Date.now();
  const rows = {
    jobs: [] as (typeof jobs.$inferInsert)[],
    executions: [] as (typeof jobExecutions.$inferInsert)[],
    logs: [] as (typeof jobLogs.$inferInsert)[],
    dead: [] as (typeof deadLetterQueue.$inferInsert)[],
    heartbeats: [] as (typeof workerHeartbeats.$inferInsert)[],
  };

  // One worker that was shut down, and one that crashed three hours ago.
  const crashAt = now - 3 * 3_600_000;
  const handlers = ["http-request"];
  const steady = randomUUID();
  const crashed = randomUUID();
  await tx.insert(workers).values([
    {
      id: steady, projectId, hostname: "worker-1", pid: 4120, concurrency: 5, status: "offline",
      registeredAt: new Date(now - 26 * 3_600_000), lastHeartbeat: new Date(now - 60_000), stoppedAt: new Date(now - 60_000),
      metadata: { handlers },
    },
    {
      id: crashed, projectId, hostname: "worker-2", pid: 4188, concurrency: 5, status: "offline",
      registeredAt: new Date(now - 20 * 3_600_000), lastHeartbeat: new Date(crashAt), metadata: { handlers },
    },
  ]);
  const beat = (workerId: string, at: number, memoryMb: number) =>
    rows.heartbeats.push({
      workerId, recordedAt: new Date(at), currentJobs: 1 + Math.floor(random() * 3), memoryMb,
      cpuPercent: Math.round(random() * 200) / 10,
    });

  // ── Successful jobs, spread over the last day ─────────────────────────────
  for (let i = 0; i < 140; i++) {
    const template = SUCCESSES[Math.floor(random() * SUCCESSES.length)]!;
    const jobId = randomUUID();
    const executionId = randomUUID();
    const durationMs = Math.round(template.typicalMs * (0.6 + random() * 0.9 + (random() < 0.05 ? 3 : 0)));
    const startedAt = now - Math.floor(random() ** 1.3 * 23.5 * 3_600_000) - 120_000;
    const at = (offset: number) => new Date(startedAt + offset);
    rows.jobs.push({
      id: jobId, queueId: queueIds[template.queue], name: template.name, status: "completed",
      payload: { url: `${target}${template.path}`, method: "POST", body: { ref: `ord_${7000 + i}` } },
      attemptCount: 1, maxAttempts: POLICIES[QUEUES[template.queue].policy].maxAttempts,
      runAt: at(-400), createdAt: at(-400), claimedAt: at(-20), startedAt: at(0), completedAt: at(durationMs), updatedAt: at(durationMs),
      elapsedMs: durationMs, workerId: steady, result: { statusCode: 200, responseTimeMs: durationMs - 3, body: { ok: true } },
    });
    rows.executions.push({
      id: executionId, jobId, workerId: steady, attemptNumber: 1, status: "completed",
      startedAt: at(0), completedAt: at(durationMs), durationMs, result: { statusCode: 200 },
    });
    const log = (offset: number, message: string) =>
      rows.logs.push({ jobId, executionId, level: "info", message, loggedAt: at(offset) });
    log(0, "Attempt 1 of 3 started".replace("3", String(POLICIES[QUEUES[template.queue].policy].maxAttempts)));
    log(1, `Sending POST ${target}${template.path}`);
    log(durationMs - 1, `Received HTTP 200 in ${durationMs - 3}ms`);
    log(durationMs, `Attempt 1 completed in ${durationMs}ms`);
  }

  // ── Failed jobs, with every attempt, its logs and the dead letter entry ───
  const fail = (story: Omit<FailureStory, "minutesAgo">, failedAt: number, workerId: string, lost: boolean) => {
    const policy = POLICIES[QUEUES[story.queue].policy];
    const jobId = randomUUID();
    const { error, durationMs, logs } = story.attempt;
    const stack = lost ? null : `Error: ${error}\n    at runHandler (packages/worker/src/httpRequest.ts)\n    at Executor.execute (packages/worker/src/executor.ts)`;

    // Work backwards from the final failure to find when each attempt started.
    const delays = Array.from({ length: policy.maxAttempts - 1 }, (_, i) => calculateDelay(policy, i + 1, random));
    let cursor = failedAt - delays.reduce((a, b) => a + b, 0) - durationMs * policy.maxAttempts;
    const createdAt = new Date(cursor - 300);

    for (let attempt = 1; attempt <= policy.maxAttempts; attempt++) {
      const executionId = randomUUID();
      const start = cursor;
      const end = start + durationMs;
      const log = (offset: number, level: LogLevel, message: string, metadata?: Record<string, unknown>) =>
        rows.logs.push({ jobId, executionId, level, message, metadata, loggedAt: new Date(start + offset) });

      log(0, "info", `Attempt ${attempt} of ${policy.maxAttempts} started`);
      logs.forEach(([level, message, metadata], i) => log(1 + i, level, message, metadata));
      if (lost) {
        log(durationMs, attempt < policy.maxAttempts ? "warn" : "error", `${error} ${attempt < policy.maxAttempts ? "Job returned to the queue." : "No attempts left."}`);
      } else {
        log(durationMs, "error", `Attempt ${attempt} failed after ${durationMs}ms: ${error}`);
        if (attempt < policy.maxAttempts) log(durationMs + 1, "info", `Retrying in ${delays[attempt - 1]}ms`, { delayMs: delays[attempt - 1] });
        else log(durationMs + 1, "error", "No attempts left. Moved to the dead letter queue.");
      }
      rows.executions.push({
        id: executionId, jobId, workerId, attemptNumber: attempt, status: "failed", startedAt: new Date(start),
        completedAt: new Date(end), durationMs, errorMessage: error, errorStack: stack, errorSignature: errorSignature(error),
      });
      cursor = end + (delays[attempt - 1] ?? 0);
    }

    rows.jobs.push({
      id: jobId, queueId: queueIds[story.queue], name: story.name, payload: story.payload, status: "dead",
      attemptCount: policy.maxAttempts, maxAttempts: policy.maxAttempts, runAt: createdAt, createdAt,
      startedAt: new Date(failedAt - durationMs), failedAt: new Date(failedAt), updatedAt: new Date(failedAt),
      elapsedMs: lost ? null : durationMs, workerId: lost ? null : workerId, errorMessage: error, errorStack: stack,
    });
    rows.dead.push({
      jobId, queueId: queueIds[story.queue], reason: lost ? "Worker lost on the final attempt" : "Max attempts exceeded",
      finalError: error, finalStack: stack, attemptCount: policy.maxAttempts, movedAt: new Date(failedAt),
    });
    if (!lost) for (let t = -100_000; t <= 100_000; t += 20_000) beat(workerId, failedAt + t, 90 + Math.round(random() * 20));
  };

  for (const story of failureStories(target)) {
    for (const minutes of story.minutesAgo) fail(story, now - minutes * 60_000, steady, false);
  }

  // A job that took worker-2 down on each attempt. Memory climbs until the end.
  const lostMs = 34_000;
  fail(
    {
      queue: "reports",
      name: "http-request:build-annual-archive",
      payload: { url: `${target}/reports/archive?year=2025`, method: "POST", timeoutMs: 300_000 },
      attempt: {
        error: "Worker lost: no heartbeat for 30s while this job was running.",
        durationMs: lostMs,
        logs: [["info", `Sending POST ${target}/reports/archive`, { timeoutMs: 300_000 }]],
      },
    },
    crashAt + 30_000,
    crashed,
    true
  );
  for (let i = 0; i < 24; i++) beat(crashed, crashAt - i * 5000, Math.max(120, 1480 - i * 62));

  await tx.insert(jobs).values(rows.jobs);
  await tx.insert(jobExecutions).values(rows.executions);
  await tx.insert(jobLogs).values(rows.logs);
  await tx.insert(deadLetterQueue).values(rows.dead);
  await tx.insert(workerHeartbeats).values(rows.heartbeats);
}

/** Waiting jobs, so that something happens as soon as a worker starts. */
async function createLiveJobs(tx: DbOrTx, queueIds: Record<QueueName, string>, target: string): Promise<void> {
  const live = (queue: QueueName, name: string, payload: Record<string, unknown>, delaySeconds = 0) => ({
    queueId: queueIds[queue],
    name,
    payload,
    maxAttempts: POLICIES[QUEUES[queue].policy].maxAttempts,
    status: delaySeconds > 0 ? ("scheduled" as const) : ("queued" as const),
    runAt: sql`now() + make_interval(secs => ${delaySeconds})`,
  });
  await tx.insert(jobs).values([
    live("orders", "http-request:sync-order", { url: `${target}/orders`, method: "POST", body: { ref: "ord_7801" } }),
    live("orders", "http-request:reserve-stock", { url: `${target}/inventory/reserve`, method: "POST" }),
    live("billing", "http-request:capture-payment", { url: `${target}/slow/600`, method: "POST" }),
    // Fails twice, then succeeds: the retry policy at work.
    live("webhooks", "http-request:partner-order-created", { url: `${target}/flaky/demo?failures=2`, method: "POST" }),
    // Ends in the dead letter queue a few seconds after the worker starts.
    live("webhooks", "http-request:partner-shipping-update", { url: "http://localhost:4999/hooks/shipping", method: "POST" }),
    live("reports", "http-request:refresh-dashboard", { url: `${target}/reports/refresh`, method: "GET" }, 60),
  ]);

  const cron = { cronExpression: "*/5 * * * *", timezone: "UTC" };
  const nightly = { cronExpression: "0 2 * * *", timezone: "Europe/London" };
  await tx.insert(scheduledJobs).values([
    {
      queueId: queueIds.orders, name: "http-request:check-shop-api", ...cron, maxAttempts: 3,
      payload: { url: `${target}/health`, method: "GET" }, nextRunAt: nextCronRun(cron.cronExpression, cron.timezone),
    },
    {
      queueId: queueIds.reports, name: "http-request:nightly-sales-report", ...nightly, maxAttempts: 3,
      payload: { url: `${target}/reports/sales`, method: "POST" }, nextRunAt: nextCronRun(nightly.cronExpression, nightly.timezone),
    },
  ]);
}
