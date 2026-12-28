import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { eq, sql } from "drizzle-orm";
import { JOB_STATUSES, JOB_TRANSITIONS } from "@job-scheduler/shared";
import { batchJobs, deadLetterQueue, jobs, retryPolicies } from "@job-scheduler/shared/db";
import { claimJobs } from "../packages/worker/src/claim";
import { testDatabase, type TestDatabase } from "./helpers/database";
import { addJob, createApi, createExecutor, createQueue, createTenant, createWorker, type Tenant, type TestApi } from "./helpers/fixtures";

let t: TestDatabase;
let api: TestApi;
let tenant: Tenant;
let request: ReturnType<TestApi["as"]>;
before(async () => {
  t = await testDatabase("api");
  api = await createApi(t.db);
  tenant = await createTenant(t.db);
  request = api.as(tenant);
});
after(async () => {
  await api.app.close();
  await t.drop();
});
const reload = async (id: string) => (await t.db.select().from(jobs).where(eq(jobs.id, id)))[0]!;

test("registering creates an organisation the user owns, and login works", async () => {
  const user = { email: "New.User@test.dev", password: "correct horse", name: "New User" };
  const created = await api.as(null)("POST", "/api/auth/register", user);
  assert.equal(created.status, 201);
  const login = await api.as(null)("POST", "/api/auth/login", { ...user, email: "new.user@test.dev" });
  assert.equal(login.status, 200);
  const orgs = await api.app.inject({ url: "/api/orgs", headers: { authorization: `Bearer ${login.body.token}` } });
  assert.equal(orgs.json()[0].role, "owner");
  assert.equal((await api.as(null)("POST", "/api/auth/login", { ...user, password: "wrong" })).status, 401);
  assert.equal((await api.as(null)("POST", "/api/auth/register", user)).status, 409);
});

test("payloads are stored as JSON objects, not as encoded strings", async () => {
  const queue = await createQueue(t.db, tenant.projectId);
  const { body } = await request("POST", `/api/queues/${queue.id}/jobs`, { name: "test", payload: { a: { b: 1 } } });
  const [row] = await t.db.execute<{ type: string }>(sql`SELECT jsonb_typeof(payload) AS type FROM jobs WHERE id = ${body.id}`);
  assert.equal(row!.type, "object");
});

test("cancel is allowed only from queued and scheduled", async () => {
  const queue = await createQueue(t.db, tenant.projectId);
  for (const status of JOB_STATUSES) {
    const job = await addJob(t.db, queue.id, { status });
    const allowed = JOB_TRANSITIONS[status].includes("cancelled");
    const response = await request("DELETE", `/api/jobs/${job.id}`);
    assert.equal(response.status, allowed ? 204 : 409, `cancelling a ${status} job`);
    assert.equal((await reload(job.id)).status, allowed ? "cancelled" : status);
  }
});

test("retrying a job gives it a full set of attempts", async () => {
  const queue = await createQueue(t.db, tenant.projectId);
  const job = await addJob(t.db, queue.id, { status: "dead", attemptCount: 3, maxAttempts: 3, errorMessage: "boom" });
  assert.equal((await request("POST", `/api/jobs/${job.id}/retry`)).status, 200);
  const retried = await reload(job.id);
  assert.deepEqual([retried.status, retried.attemptCount, retried.errorMessage], ["queued", 0, null]);
  assert.equal((await request("POST", `/api/jobs/${job.id}/retry`)).status, 409, "it is queued now");
});

test("the dead letter list has every field, and replay runs the job again", async () => {
  const queue = await createQueue(t.db, tenant.projectId);
  const job = await addJob(t.db, queue.id, { maxAttempts: 1 });
  const workerId = await createWorker(t.db, tenant.projectId);
  const claim = () => claimJobs(t.db, { workerId, projectId: tenant.projectId, queueNames: [queue.name], slots: 1 });
  let healthy = false;
  const executor = createExecutor(t.db, tenant.projectId, workerId, async () => {
    if (!healthy) throw new Error("boom");
  });
  await executor.run((await claim())[0]!);

  const list = await request("GET", `/api/projects/${tenant.projectId}/dlq?queueId=${queue.id}`);
  const [entry] = list.body.data;
  assert.equal(entry.jobId, job.id);
  assert.equal(entry.finalError, "boom");
  assert.equal(entry.attemptCount, 1);
  assert.ok(Date.now() - new Date(entry.movedAt).getTime() < 60_000);

  healthy = true;
  assert.equal((await request("POST", `/api/dlq/${entry.id}/retry`)).status, 200);
  await executor.run((await claim())[0]!);
  assert.equal((await reload(job.id)).status, "completed");
  const [row] = await t.db.select().from(deadLetterQueue).where(eq(deadLetterQueue.id, entry.id));
  assert.ok(row!.reviewed && row!.requeuedAt);
  assert.equal((await request("POST", `/api/dlq/${entry.id}/retry`)).status, 409, "a completed job is not replayed again");
});

test("the same idempotency key gives one job, even for simultaneous requests", async () => {
  const queue = await createQueue(t.db, tenant.projectId);
  const responses = await Promise.all(
    Array.from({ length: 10 }, () => request("POST", `/api/queues/${queue.id}/jobs`, { name: "test", idempotencyKey: "k" }))
  );
  assert.equal(new Set(responses.map((r) => r.body.id)).size, 1);
  assert.equal(responses.filter((r) => r.status === 201).length, 1);
});

test("attempts come from the job, then the queue's retry policy, then the default", async () => {
  const [policy] = await t.db
    .insert(retryPolicies)
    .values({ projectId: tenant.projectId, name: "seven", maxAttempts: 7 })
    .returning();
  const withPolicy = await createQueue(t.db, tenant.projectId, { retryPolicyId: policy!.id });
  const without = await createQueue(t.db, tenant.projectId);
  const create = async (queueId: string, body: object) =>
    (await request("POST", `/api/queues/${queueId}/jobs`, { name: "test", ...body })).body.maxAttempts;
  assert.deepEqual(
    [await create(withPolicy.id, { maxAttempts: 2 }), await create(withPolicy.id, {}), await create(without.id, {})],
    [2, 7, 3]
  );
});

test("a batch links its jobs, so progress can be followed", async () => {
  const queue = await createQueue(t.db, tenant.projectId);
  const { body } = await request("POST", `/api/queues/${queue.id}/jobs/batch`, { name: "b", jobs: [{ name: "test" }, { name: "test" }] });
  const workerId = await createWorker(t.db, tenant.projectId);
  const executor = createExecutor(t.db, tenant.projectId, workerId, async () => null);
  for (const job of await claimJobs(t.db, { workerId, projectId: tenant.projectId, queueNames: [queue.name], slots: 5 })) {
    await executor.run(job);
  }
  const batch = await request("GET", `/api/batches/${body.batchId}`);
  assert.deepEqual([batch.body.completedJobs, batch.body.totalJobs, batch.body.status], [2, 2, "completed"]);
  const [row] = await t.db.select().from(batchJobs).where(eq(batchJobs.id, body.batchId));
  assert.ok(row);
});

test("queue stats work and respect the window", async () => {
  const queue = await createQueue(t.db, tenant.projectId);
  const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);
  await addJob(t.db, queue.id, { status: "completed", completedAt: hoursAgo(1), elapsedMs: 100 });
  await addJob(t.db, queue.id, { status: "completed", completedAt: hoursAgo(30), elapsedMs: 900 });
  await addJob(t.db, queue.id, { status: "dead", failedAt: hoursAgo(1) });
  const day = await request("GET", `/api/queues/${queue.id}/stats`);
  assert.equal(day.status, 200);
  assert.deepEqual([day.body.completed, day.body.failed, day.body.p50Ms], [1, 1, 100]);
  assert.equal((await request("GET", `/api/queues/${queue.id}/stats?window=48`)).body.completed, 2);
});

test("overview and metrics match a direct count, and failed includes dead", async () => {
  const other = await createTenant(t.db);
  const as = api.as(other);
  const queue = await createQueue(t.db, other.projectId);
  const now = new Date();
  const amounts = { queued: 2, completed: 5, failed: 1, dead: 3, cancelled: 1 } as const;
  for (const [status, n] of Object.entries(amounts) as [keyof typeof amounts, number][]) {
    for (let i = 0; i < n; i++) await addJob(t.db, queue.id, { status, completedAt: now, failedAt: now, elapsedMs: 10 });
  }
  const rows = await t.db.execute<{ status: string; n: number }>(sql`
    SELECT j.status, count(*)::int AS n FROM jobs j JOIN queues q ON q.id = j.queue_id
    WHERE q.project_id = ${other.projectId} GROUP BY j.status
  `);
  const expected = Object.fromEntries(rows.map((r) => [r.status, r.n]));

  const { body: overview } = await as("GET", `/api/projects/${other.projectId}/overview`);
  const { body: metrics } = await as("GET", `/api/projects/${other.projectId}/metrics`);
  for (const totals of [overview.totals, metrics.jobs]) {
    for (const status of JOB_STATUSES) assert.equal(totals[status], expected[status] ?? 0, status);
    assert.equal(totals.total, 12);
  }
  assert.deepEqual([overview.window.completed, overview.window.failed], [5, 4]);
  assert.equal(overview.attention.failingQueues[0].failed, 4);
  assert.equal(metrics.throughput.length, 24);
  assert.equal(metrics.throughput.at(-1).failed, 4);
});

test("the overview shows the same failure of the same job once, with a count", async () => {
  const other = await createTenant(t.db);
  const queue = await createQueue(t.db, other.projectId);
  const fail = async (name: string, finalError: string, minutesAgo: number) => {
    const job = await addJob(t.db, queue.id, { name, status: "dead" });
    const movedAt = new Date(Date.now() - minutesAgo * 60_000);
    const [entry] = await t.db.insert(deadLetterQueue).values({ jobId: job.id, queueId: queue.id, reason: "Max attempts exceeded", attemptCount: 3, finalError, movedAt }).returning();
    return entry!.id;
  };
  await fail("ship", "Timed out after 1500ms", 9);
  const newest = await fail("ship", "Timed out after 1731ms", 2);
  await fail("ship", "connect ECONNREFUSED 10.0.0.1:80", 5);
  await fail("bill", "Timed out after 1500ms", 7);

  const { body } = await api.as(other)("GET", `/api/projects/${other.projectId}/overview`);
  const { groups, unreviewed } = body.attention.deadLetters;
  assert.equal(unreviewed, 4);
  assert.deepEqual(groups.map((g: { jobName: string; count: number }) => [g.jobName, g.count]), [["ship", 2], ["ship", 1], ["bill", 1]]);
  assert.equal(groups[0].newestId, newest);
});

test("silent workers are not counted as online, and clean shutdowns are not reported as lost", async () => {
  const other = await createTenant(t.db);
  const longAgo = new Date(Date.now() - 600_000);
  await createWorker(t.db, other.projectId, { hostname: "alive" });
  await createWorker(t.db, other.projectId, { hostname: "crashed", lastHeartbeat: longAgo });
  await createWorker(t.db, other.projectId, { hostname: "stopped", lastHeartbeat: longAgo, stoppedAt: longAgo });
  const { body } = await api.as(other)("GET", `/api/projects/${other.projectId}/overview`);
  assert.equal(body.workers.online, 1);
  assert.deepEqual(body.attention.lostWorkers.map((w: { hostname: string }) => w.hostname), ["crashed"]);
});

test("the job list covers all queues and filters by status, queue and name", async () => {
  const other = await createTenant(t.db);
  const as = api.as(other);
  const a = await createQueue(t.db, other.projectId);
  const b = await createQueue(t.db, other.projectId);
  await addJob(t.db, a.id, { name: "alpha", status: "dead" });
  await addJob(t.db, a.id, { name: "beta_1" });
  await addJob(t.db, b.id, { name: "beta-1", status: "failed" });
  const names = async (query: string) =>
    (await as("GET", `/api/projects/${other.projectId}/jobs?${query}`)).body.data.map((j: { name: string }) => j.name).sort();
  assert.deepEqual(await names(""), ["alpha", "beta-1", "beta_1"]);
  assert.deepEqual(await names("status=failed,dead"), ["alpha", "beta-1"]);
  assert.deepEqual(await names(`queueId=${a.id}`), ["alpha", "beta_1"]);
  assert.deepEqual(await names("name=beta_"), ["beta_1"], "an underscore is not a wildcard");
});

test("deleting a queue removes its jobs, executions and logs", async () => {
  const queue = await createQueue(t.db, tenant.projectId);
  const job = await addJob(t.db, queue.id);
  const workerId = await createWorker(t.db, tenant.projectId);
  const executor = createExecutor(t.db, tenant.projectId, workerId, async () => null);
  for (const j of await claimJobs(t.db, { workerId, projectId: tenant.projectId, queueNames: [queue.name], slots: 1 })) await executor.run(j);
  assert.equal((await request("DELETE", `/api/queues/${queue.id}`)).status, 204);
  assert.equal(await reload(job.id), undefined);
});
