import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { eq, sql } from "drizzle-orm";
import { jobs } from "@job-scheduler/shared/db";
import { claimJobs, type ClaimedJob } from "../packages/worker/src/claim";
import { testDatabase, type TestDatabase } from "./helpers/database";
import { addJob, createExecutor, createQueue, createTenant, createWorker } from "./helpers/fixtures";

let t: TestDatabase;
before(async () => void (t = await testDatabase("claiming", 50)));
after(() => t.drop());

test("50 concurrent claimers on 100 jobs never claim the same job twice", async () => {
  const { projectId } = await createTenant(t.db);
  const queue = await createQueue(t.db, projectId, { concurrencyLimit: 1000 });
  await t.db.insert(jobs).values(Array.from({ length: 100 }, () => ({ queueId: queue.id, name: "test" })));

  const claims: string[] = [];
  const claimer = async () => {
    const workerId = await createWorker(t.db, projectId);
    while (claims.length < 100) {
      const got = await claimJobs(t.db, { workerId, projectId, queueNames: null, slots: 1 });
      claims.push(...got.map((j) => j.id));
    }
  };
  await Promise.all(Array.from({ length: 50 }, claimer));

  assert.equal(claims.length, 100);
  assert.equal(new Set(claims).size, 100);
});

test("the concurrency limit holds with several workers", async () => {
  const { projectId } = await createTenant(t.db);
  const queue = await createQueue(t.db, projectId, { concurrencyLimit: 3 });
  await t.db.insert(jobs).values(Array.from({ length: 40 }, () => ({ queueId: queue.id, name: "test" })));

  let running = 0;
  let peak = 0;
  let finished = 0;
  // The first jobs wait until three run at once. Without this, a slow machine
  // can finish one before the next starts, and the limit is never reached.
  let limitReached = () => {};
  const atLimit = new Promise<void>((resolve) => (limitReached = resolve));
  const giveUp = setTimeout(() => limitReached(), 10_000);
  const work = async () => {
    peak = Math.max(peak, ++running);
    if (running === 3) limitReached();
    await atLimit;
    await new Promise((resolve) => setTimeout(resolve, 5));
    running--;
    finished++;
  };
  const worker = async () => {
    const workerId = await createWorker(t.db, projectId);
    const executor = createExecutor(t.db, projectId, workerId, work);
    while (finished < 40) {
      const claimed = await claimJobs(t.db, { workerId, projectId, queueNames: null, slots: 10 });
      const [active] = await t.db.execute<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM jobs WHERE queue_id = ${queue.id} AND status IN ('claimed', 'running')`
      );
      assert.ok(active!.n <= 3, `${active!.n} jobs were active in the database`);
      await Promise.all(claimed.map((job) => executor.run(job)));
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  clearTimeout(giveUp);

  assert.equal(finished, 40);
  assert.equal(peak, 3, "the limit was reached, and never passed");
});

test("a worker only claims jobs from its own project", async () => {
  const mine = await createTenant(t.db);
  const other = await createTenant(t.db);
  // Same queue name in both projects, as every project has a "default" queue.
  const myQueue = await createQueue(t.db, mine.projectId, { name: "default" });
  const otherQueue = await createQueue(t.db, other.projectId, { name: "default" });
  const myJob = await addJob(t.db, myQueue.id);
  const otherJob = await addJob(t.db, otherQueue.id);

  const workerId = await createWorker(t.db, mine.projectId);
  const claimed = await claimJobs(t.db, { workerId, projectId: mine.projectId, queueNames: ["default"], slots: 10 });
  assert.deepEqual(claimed.map((j) => j.id), [myJob.id]);
  const [untouched] = await t.db.select().from(jobs).where(eq(jobs.id, otherJob.id));
  assert.equal(untouched!.status, "queued");
});

test("claims follow queue priority, then job priority, and skip paused queues and future jobs", async () => {
  const { projectId } = await createTenant(t.db);
  const urgent = await createQueue(t.db, projectId, { priority: 1 });
  const normal = await createQueue(t.db, projectId, { priority: 5 });
  const paused = await createQueue(t.db, projectId, { priority: 1, paused: true });
  const low = await addJob(t.db, normal.id, { priority: 9 });
  const high = await addJob(t.db, normal.id, { priority: 1 });
  const first = await addJob(t.db, urgent.id, { priority: 9 });
  await addJob(t.db, paused.id);
  await addJob(t.db, normal.id, { runAt: new Date(Date.now() + 60_000) });

  const workerId = await createWorker(t.db, projectId);
  const order: ClaimedJob[] = [];
  for (let i = 0; i < 5; i++) order.push(...(await claimJobs(t.db, { workerId, projectId, queueNames: null, slots: 1 })));
  assert.deepEqual(order.map((j) => j.id), [first.id, high.id, low.id]);
});

test("a claim does not overwrite a cancel that is still being committed", async () => {
  const { projectId } = await createTenant(t.db);
  const queue = await createQueue(t.db, projectId);
  const job = await addJob(t.db, queue.id);
  const workerId = await createWorker(t.db, projectId);
  let claim!: Promise<ClaimedJob[]>;
  await t.db.transaction(async (tx) => {
    await tx.update(jobs).set({ status: "cancelled" }).where(eq(jobs.id, job.id));
    claim = claimJobs(t.db, { workerId, projectId, queueNames: null, slots: 1 });
    await new Promise((resolve) => setTimeout(resolve, 200)); // the claim runs while the row is locked
  });
  assert.deepEqual(await claim, []);
  const [row] = await t.db.select().from(jobs).where(eq(jobs.id, job.id));
  assert.equal(row!.status, "cancelled");
});
