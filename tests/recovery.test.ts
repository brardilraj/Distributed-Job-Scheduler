import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { eq, sql } from "drizzle-orm";
import { deadLetterQueue, jobExecutions, jobs, workers } from "@job-scheduler/shared/db";
import { recoverStaleJobs } from "../packages/api/src/services/maintenance";
import { claimJobs } from "../packages/worker/src/claim";
import { Heartbeat } from "../packages/worker/src/heartbeat";
import { testDatabase, type TestDatabase } from "./helpers/database";
import { addJob, createExecutor, createQueue, createTenant, createWorker, silentLog, until, type Tenant } from "./helpers/fixtures";

const STALE_MS = 30_000;
let t: TestDatabase;
let tenant: Tenant;
before(async () => {
  t = await testDatabase("recovery");
  tenant = await createTenant(t.db);
});
after(() => t.drop());

const reload = async (id: string) => (await t.db.select().from(jobs).where(eq(jobs.id, id)))[0]!;
const silence = (workerId: string) =>
  t.db.update(workers).set({ lastHeartbeat: sql`now() - interval '1 minute'` }).where(eq(workers.id, workerId));

/** A worker that has started a job and is waiting inside the handler. */
async function startHangingJob(maxAttempts = 3) {
  const queue = await createQueue(t.db, tenant.projectId);
  const job = await addJob(t.db, queue.id, { maxAttempts });
  const workerId = await createWorker(t.db, tenant.projectId);
  let finish!: (value: unknown) => void;
  const executor = createExecutor(t.db, tenant.projectId, workerId, () => new Promise((resolve) => (finish = resolve)));
  const [claimed] = await claimJobs(t.db, { workerId, projectId: tenant.projectId, queueNames: [queue.name], slots: 1 });
  const done = executor.run(claimed!);
  await until(async () => (await reload(job.id)).status === "running" && Boolean(finish));
  return { queue, job, workerId, done, finish: (value: unknown) => finish(value) };
}

test("jobs from a dead worker go back to the queue and finish on another worker", async () => {
  const { queue, job, workerId } = await startHangingJob();
  assert.deepEqual(await recoverStaleJobs(t.db, STALE_MS), { requeued: [], dead: [] }, "a live worker keeps its job");

  await silence(workerId);
  assert.deepEqual((await recoverStaleJobs(t.db, STALE_MS)).requeued, [job.id]);
  const [worker] = await t.db.select().from(workers).where(eq(workers.id, workerId));
  assert.equal(worker!.status, "offline");
  const [execution] = await t.db.select().from(jobExecutions).where(eq(jobExecutions.jobId, job.id));
  assert.equal(execution!.status, "failed");
  assert.match(execution!.errorMessage!, /^Worker lost/);

  const second = await createWorker(t.db, tenant.projectId);
  const executor = createExecutor(t.db, tenant.projectId, second, async () => "from the second worker");
  for (const claimed of await claimJobs(t.db, { workerId: second, projectId: tenant.projectId, queueNames: [queue.name], slots: 1 })) {
    await executor.run(claimed);
  }
  const finished = await reload(job.id);
  assert.equal(finished.status, "completed");
  assert.equal(finished.attemptCount, 2);
});

test("a worker that lost its job cannot write a result", async () => {
  const { queue, job, workerId, done, finish } = await startHangingJob();
  await silence(workerId);
  await recoverStaleJobs(t.db, STALE_MS);

  const second = await createWorker(t.db, tenant.projectId);
  const [claimed] = await claimJobs(t.db, { workerId: second, projectId: tenant.projectId, queueNames: [queue.name], slots: 1 });
  let finishSecond!: (value: unknown) => void;
  const executor = createExecutor(t.db, tenant.projectId, second, () => new Promise((resolve) => (finishSecond = resolve)));
  const secondDone = executor.run(claimed!);
  await until(async () => (await reload(job.id)).status === "running" && Boolean(finishSecond));

  // The first worker was only slow. It finishes while the second one is running.
  finish("late result from the first worker");
  await done;
  assert.equal((await reload(job.id)).status, "running", "the late result was ignored");

  finishSecond("second");
  await secondDone;
  const final = await reload(job.id);
  assert.equal(final.status, "completed");
  assert.equal(final.result, "second");
});

test("a job that loses its worker on the last attempt goes to the dead letter queue", async () => {
  const { job, workerId } = await startHangingJob(1);
  await silence(workerId);
  assert.deepEqual((await recoverStaleJobs(t.db, STALE_MS)).dead, [job.id]);
  assert.equal((await reload(job.id)).status, "dead");
  const [entry] = await t.db.select().from(deadLetterQueue).where(eq(deadLetterQueue.jobId, job.id));
  assert.match(entry!.finalError!, /^Worker lost/);
});

test("a job that was claimed but never started does not lose an attempt", async () => {
  const queue = await createQueue(t.db, tenant.projectId);
  const job = await addJob(t.db, queue.id, { maxAttempts: 1 });
  const workerId = await createWorker(t.db, tenant.projectId);
  await claimJobs(t.db, { workerId, projectId: tenant.projectId, queueNames: [queue.name], slots: 1 });
  await silence(workerId);
  assert.deepEqual((await recoverStaleJobs(t.db, STALE_MS)).requeued, [job.id]);
  assert.equal((await reload(job.id)).attemptCount, 0);
});

test("two API instances recover a job only once", async () => {
  const { job, workerId } = await startHangingJob();
  await silence(workerId);
  const results = await Promise.all(Array.from({ length: 5 }, () => recoverStaleJobs(t.db, STALE_MS)));
  assert.deepEqual(results.flatMap((r) => r.requeued), [job.id]);
});

test("a live worker hands back a job it is not running", async () => {
  const queue = await createQueue(t.db, tenant.projectId);
  const job = await addJob(t.db, queue.id);
  const workerId = await createWorker(t.db, tenant.projectId);
  await claimJobs(t.db, { workerId, projectId: tenant.projectId, queueNames: [queue.name], slots: 1 });
  await t.db.update(jobs).set({ claimedAt: sql`now() - interval '1 minute'` }).where(eq(jobs.id, job.id));

  const executor = createExecutor(t.db, tenant.projectId, workerId, async () => null);
  await new Heartbeat({ db: t.db, workerId, executor, concurrency: 1, staleTimeoutMs: STALE_MS, log: silentLog }).beat();
  assert.equal((await reload(job.id)).status, "queued");
});
