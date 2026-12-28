import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { eq } from "drizzle-orm";
import {
  batchJobs,
  deadLetterQueue,
  diagnosisRuns,
  projects,
  queues,
  retryPolicies,
  scheduledJobs,
} from "@job-scheduler/shared/db";
import { testDatabase, type TestDatabase } from "./helpers/database";
import { addJob, createApi, createQueue, createTenant, createUser, createWorker, type Tenant, type TestApi } from "./helpers/fixtures";

let t: TestDatabase;
let api: TestApi;
let tenant: Tenant;
let outsider: Tenant;
let ids: Record<string, string>;

before(async () => {
  t = await testDatabase("access");
  api = await createApi(t.db);
  tenant = await createTenant(t.db);
  outsider = await createTenant(t.db);
  const queue = await createQueue(t.db, tenant.projectId);
  const job = await addJob(t.db, queue.id, { status: "dead" });
  const [batch] = await t.db.insert(batchJobs).values({ queueId: queue.id, name: "b" }).returning();
  const [dlq] = await t.db
    .insert(deadLetterQueue)
    .values({ jobId: job.id, queueId: queue.id, reason: "r", attemptCount: 1 })
    .returning();
  const [schedule] = await t.db
    .insert(scheduledJobs)
    .values({ queueId: queue.id, name: "s", cronExpression: "0 0 * * *" })
    .returning();
  const [run] = await t.db
    .insert(diagnosisRuns)
    .values({ projectId: tenant.projectId, dlqId: dlq!.id, jobId: job.id, model: "m", promptVersion: "p", status: "failed" })
    .returning();
  ids = {
    orgId: tenant.orgId,
    projectId: tenant.projectId,
    queueId: queue.id,
    jobId: job.id,
    batchId: batch!.id,
    dlqId: dlq!.id,
    scheduleId: schedule!.id,
    runId: run!.id,
    workerId: await createWorker(t.db, tenant.projectId),
  };
});
after(async () => {
  await api.app.close();
  await t.drop();
});

/** Every /api route that a signed-in user can call with a resource ID in the URL. */
const resourceRoutes = () =>
  api.routes
    .filter((r) => r.url.startsWith("/api/") && r.url.includes(":") && r.method !== "OPTIONS")
    // Called by workers with an API key. Covered separately below.
    .filter((r) => !r.url.endsWith("/deregister"));
const fill = (url: string) =>
  url.replace(/:(\w+)/g, (_, name: string) => {
    assert.ok(ids[name], `the test has no ID for :${name}`);
    return ids[name];
  });

test("the route list is complete enough to mean something", () => {
  assert.ok(resourceRoutes().length >= 35, `only ${resourceRoutes().length} routes found`);
});

test("a user from another organisation is refused on every resource route", async () => {
  const request = api.as(outsider);
  for (const { method, url } of resourceRoutes()) {
    const { status } = await request(method as "GET", fill(url), method === "GET" ? undefined : {});
    assert.equal(status, 404, `${method} ${url} returned ${status}`);
  }
  const [queue] = await t.db.select().from(queues).where(eq(queues.id, ids.queueId!));
  assert.equal(queue?.paused, false, "nothing was changed or deleted");
});

test("every route except sign-in and health needs a login", async () => {
  const request = api.as(null);
  const open = ["/api/auth/login", "/api/auth/register", "/health"];
  for (const { method, url } of api.routes.filter((r) => r.method !== "OPTIONS" && !open.includes(r.url) && r.url !== "*")) {
    const { status } = await request(method as "GET", fill(url), method === "GET" ? undefined : {});
    assert.equal(status, 401, `${method} ${url} returned ${status}`);
  }
});

test("a viewer can read everything and change nothing", async () => {
  const viewer = api.as(await createUser(t.db, tenant.orgId, "viewer"));
  for (const { method, url } of resourceRoutes()) {
    const { status } = await viewer(method as "GET", fill(url), method === "GET" ? undefined : {});
    assert.equal(status, method === "GET" ? 200 : 403, `${method} ${url} returned ${status}`);
  }
});

test("a member can run jobs but not change queues, keys or members", async () => {
  const member = api.as(await createUser(t.db, tenant.orgId, "member"));
  assert.equal((await member("POST", `/api/queues/${ids.queueId}/jobs`, { name: "test" })).status, 201);
  assert.equal((await member("PUT", `/api/queues/${ids.queueId}`, { priority: 1 })).status, 403);
  assert.equal((await member("DELETE", `/api/queues/${ids.queueId}`)).status, 403);
  assert.equal((await member("POST", `/api/projects/${ids.projectId}/api-key`)).status, 403);
  assert.equal((await member("POST", `/api/orgs/${ids.orgId}/members`, { email: "a@b.dev", role: "admin" })).status, 403);
});

test("an admin cannot change the owner's role", async () => {
  const admin = api.as(await createUser(t.db, tenant.orgId, "admin"));
  const { status } = await admin("POST", `/api/orgs/${ids.orgId}/members`, { email: tenant.email, role: "viewer" });
  assert.equal(status, 403);
});

test("IDs from another project are refused inside a request body", async () => {
  const queue = await createQueue(t.db, outsider.projectId);
  const request = api.as(outsider);
  const [policy] = await t.db
    .insert(retryPolicies)
    .values({ projectId: tenant.projectId, name: "p" })
    .returning();
  assert.equal((await request("POST", `/api/queues/${queue.id}/jobs`, { name: "test", dependsOn: [ids.jobId] })).status, 400);
  assert.equal((await request("PUT", `/api/queues/${queue.id}`, { retryPolicyId: policy!.id })).status, 400);
});

test("a malformed ID is a 404, not a server error", async () => {
  assert.equal((await api.as(tenant)("GET", "/api/jobs/not-a-uuid")).status, 404);
});

test("a worker cannot deregister another project's worker", async () => {
  const call = (apiKey: string) =>
    api.app.inject({ method: "POST", url: `/api/workers/${ids.workerId}/deregister`, headers: { "x-api-key": apiKey } });
  assert.equal((await call(outsider.apiKey)).statusCode, 404);
  assert.equal((await call(tenant.apiKey)).statusCode, 200);
});

test("a new API key is returned once, works, and replaces the old one", async () => {
  const { apiKey: oldKey, projectId } = outsider;
  const { status, body } = await api.as(outsider)("POST", `/api/projects/${projectId}/api-key`);
  assert.equal(status, 200);
  const register = (key: string) =>
    api.app.inject({ method: "POST", url: "/api/workers/register", headers: { "x-api-key": key }, payload: { hostname: "w", pid: 1 } });
  assert.equal((await register(body.apiKey)).statusCode, 201);
  assert.equal((await register(oldKey)).statusCode, 401);
  const [row] = await t.db.select().from(projects).where(eq(projects.id, projectId));
  assert.ok(!JSON.stringify(row).includes(body.apiKey), "only the hash is stored");
});
