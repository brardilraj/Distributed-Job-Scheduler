import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { asc, eq, sql } from "drizzle-orm";
import { calculateDelay, DEFAULT_RETRY_POLICY, type RetryPolicy } from "@job-scheduler/shared";
import {
  batchJobs,
  createDb,
  deadLetterQueue,
  jobExecutions,
  jobLogs,
  jobs,
  retryPolicies,
} from "@job-scheduler/shared/db";
import { claimJobs } from "../packages/worker/src/claim";
import type { JobHandler } from "../packages/worker/src/handlers";
import { testDatabase, type TestDatabase } from "./helpers/database";
import { addJob, createExecutor, createQueue, createTenant, createWorker, type Tenant } from "./helpers/fixtures";

let t: TestDatabase;
let tenant: Tenant;
let workerId: string;
before(async () => {
  t = await testDatabase("execution");
  tenant = await createTenant(t.db);
  workerId = await createWorker(t.db, tenant.projectId);
});
after(() => t.drop());

const failing: JobHandler = async () => {
  throw new Error("boom");
};
const claim = (queueName: string) =>
  claimJobs(t.db, { workerId, projectId: tenant.projectId, queueNames: [queueName], slots: 10 });
const reload = async (id: string) => (await t.db.select().from(jobs).where(eq(jobs.id, id)))[0]!;

test("a successful job records its result, execution and log", async () => {
  const queue = await createQueue(t.db, tenant.projectId);
  const { id } = await addJob(t.db, queue.id, { payload: { n: 2 } });
  const executor = createExecutor(t.db, tenant.projectId, workerId, async (payload, ctx) => {
    await ctx.log("info", "doubling");
    return { value: (payload.n as number) * 2 };
  });
  for (const job of await claim(queue.name)) await executor.run(job);

  const job = await reload(id);
  assert.equal(job.status, "completed");
  assert.deepEqual(job.result, { value: 4 });
  assert.equal(job.attemptCount, 1);
  assert.equal(job.currentExecutionId, null);
  const [execution] = await t.db.select().from(jobExecutions).where(eq(jobExecutions.jobId, id));
  assert.equal(execution!.status, "completed");
  const logs = await t.db.select().from(jobLogs).where(eq(jobLogs.jobId, id)).orderBy(asc(jobLogs.loggedAt));
  assert.deepEqual(logs.map((l) => l.message.replace(/\d+ms/, "Nms")), [
    "Attempt 1 of 3 started",
    "doubling",
    "Attempt 1 completed in Nms",
  ]);
});

test("calculateDelay covers every strategy, the cap and the jitter range", () => {
  const base: RetryPolicy = { strategy: "fixed", initialDelayMs: 200, maxDelayMs: 1000, multiplier: 3, jitter: false };
  const delays = (policy: RetryPolicy) => [1, 2, 3, 4].map((attempt) => calculateDelay(policy, attempt));
  assert.deepEqual(delays(base), [200, 200, 200, 200]);
  assert.deepEqual(delays({ ...base, strategy: "linear" }), [200, 400, 600, 800]);
  assert.deepEqual(delays({ ...base, strategy: "exponential" }), [200, 600, 1000, 1000]);
  assert.equal(calculateDelay({ ...base, jitter: true }, 1, () => 0), 100);
  assert.equal(calculateDelay({ ...base, jitter: true }, 1, () => 1), 200);
});

test("backoff follows the queue's own retry policy", async () => {
  const [policy] = await t.db
    .insert(retryPolicies)
    .values({
      projectId: tenant.projectId, name: "linear", strategy: "linear",
      initialDelayMs: 40_000, maxDelayMs: 100_000, jitter: false,
    })
    .returning();
  const queue = await createQueue(t.db, tenant.projectId, { retryPolicyId: policy!.id });
  const { id } = await addJob(t.db, queue.id, { maxAttempts: 4 });
  const executor = createExecutor(t.db, tenant.projectId, workerId, failing);

  // A default policy would give at most 1, 2 and 4 seconds here.
  for (const expected of [40, 80, 100]) {
    for (const job of await claim(queue.name)) await executor.run(job);
    const [row] = await t.db.execute<{ status: string; delay: number }>(
      sql`SELECT status, extract(epoch FROM run_at - failed_at)::float AS delay FROM jobs WHERE id = ${id}`
    );
    assert.equal(row!.status, "queued");
    assert.ok(Math.abs(row!.delay - expected) < 0.5, `expected ${expected}s, got ${row!.delay}s`);
    await t.db.update(jobs).set({ runAt: new Date() }).where(eq(jobs.id, id));
  }
});

test("a queue without a policy uses the default", async () => {
  const queue = await createQueue(t.db, tenant.projectId);
  const { id } = await addJob(t.db, queue.id);
  const executor = createExecutor(t.db, tenant.projectId, workerId, failing);
  for (const job of await claim(queue.name)) await executor.run(job);
  const [row] = await t.db.execute<{ delay: number }>(
    sql`SELECT extract(epoch FROM run_at - failed_at)::float * 1000 AS delay FROM jobs WHERE id = ${id}`
  );
  assert.ok(row!.delay >= DEFAULT_RETRY_POLICY.initialDelayMs * 0.5 - 1 && row!.delay <= DEFAULT_RETRY_POLICY.initialDelayMs + 1);
});

test("a job without attempts left goes to the dead letter queue, or fails when that is off", async () => {
  const executor = createExecutor(t.db, tenant.projectId, workerId, failing);
  for (const deadLetterQueueEnabled of [true, false]) {
    const queue = await createQueue(t.db, tenant.projectId, { deadLetterQueueEnabled });
    const { id } = await addJob(t.db, queue.id, { maxAttempts: 1 });
    for (const job of await claim(queue.name)) await executor.run(job);
    assert.equal((await reload(id)).status, deadLetterQueueEnabled ? "dead" : "failed");
    const entries = await t.db.select().from(deadLetterQueue).where(eq(deadLetterQueue.jobId, id));
    assert.deepEqual(
      entries.map((e) => [e.finalError, e.attemptCount]),
      deadLetterQueueEnabled ? [["boom", 1]] : []
    );
  }
});

test("batch progress counts completed and failed jobs, also when they finish together", async () => {
  const queue = await createQueue(t.db, tenant.projectId);
  const [batch] = await t.db.insert(batchJobs).values({ queueId: queue.id, name: "b", totalJobs: 10 }).returning();
  for (let i = 0; i < 10; i++) await addJob(t.db, queue.id, { batchId: batch!.id, maxAttempts: 1, payload: { fail: i < 3 } });
  const executor = createExecutor(t.db, tenant.projectId, workerId, async ({ fail }) => {
    if (fail) throw new Error("boom");
  });
  const load = async () => (await t.db.select().from(batchJobs).where(eq(batchJobs.id, batch!.id)))[0]!;

  const claimed = await claim(queue.name);
  assert.equal(claimed.length, 10);
  await executor.run(claimed[0]!);
  const partway = await load();
  assert.equal(partway.status, "running");
  assert.equal(partway.completedJobs + partway.failedJobs, 1);

  await Promise.all(claimed.slice(1).map((job) => executor.run(job)));
  const done = await load();
  assert.deepEqual([done.completedJobs, done.failedJobs, done.status], [7, 3, "partial"]);
  assert.ok(done.completedAt);
});

test("a dependent job is queued only when all its dependencies are complete", async () => {
  const queue = await createQueue(t.db, tenant.projectId);
  const first = await addJob(t.db, queue.id);
  const second = await addJob(t.db, queue.id);
  const waiting = await addJob(t.db, queue.id, { status: "scheduled", dependsOn: [first.id, second.id] });
  const executor = createExecutor(t.db, tenant.projectId, workerId, async () => null);
  const claimed = await claim(queue.name);
  await executor.run(claimed[0]!);
  assert.equal((await reload(waiting.id)).status, "scheduled");
  await executor.run(claimed[1]!);
  assert.equal((await reload(waiting.id)).status, "queued");
});

test("a database error does not leak a concurrency slot", async () => {
  const queue = await createQueue(t.db, tenant.projectId);
  await addJob(t.db, queue.id);
  const [job] = await claim(queue.name);
  const broken = createDb("postgresql://nobody:wrong@127.0.0.1:1/none", { max: 1 });
  const executor = createExecutor(broken.db, tenant.projectId, workerId, async () => null);
  const run = executor.run(job!);
  assert.equal(executor.activeCount, 1);
  await run; // must not reject
  assert.equal(executor.activeCount, 0);
  await broken.close();
});
