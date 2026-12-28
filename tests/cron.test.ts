import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { eq } from "drizzle-orm";
import { jobs, scheduledJobs } from "@job-scheduler/shared/db";
import { nextCronRun } from "../packages/api/src/services/cron";
import { promoteScheduledJobs, runDueSchedules } from "../packages/api/src/services/maintenance";
import { testDatabase, type TestDatabase } from "./helpers/database";
import { addJob, createApi, createQueue, createTenant, type TestApi } from "./helpers/fixtures";

let t: TestDatabase;
let api: TestApi;
let queueId: string;
let request: ReturnType<TestApi["as"]>;
before(async () => {
  t = await testDatabase("cron");
  api = await createApi(t.db);
  const tenant = await createTenant(t.db);
  queueId = (await createQueue(t.db, tenant.projectId)).id;
  request = api.as(tenant);
});
after(async () => {
  await api.app.close();
  await t.drop();
});

test("next run times are correct, including timezones and daylight saving", () => {
  const next = (expression: string, timezone: string, from: string) => nextCronRun(expression, timezone, new Date(from)).toISOString();
  assert.equal(next("0 0 1 1 *", "UTC", "2026-03-10T12:00:00Z"), "2027-01-01T00:00:00.000Z");
  assert.equal(next("*/15 * * * *", "UTC", "2026-03-10T12:07:00Z"), "2026-03-10T12:15:00.000Z");
  assert.equal(next("30 9 * * 1-5", "UTC", "2026-03-13T10:00:00Z"), "2026-03-16T09:30:00.000Z"); // Friday to Monday
  assert.equal(next("0 9 * * *", "Asia/Kolkata", "2026-03-10T12:00:00Z"), "2026-03-11T03:30:00.000Z");
  // New York is UTC-5 in winter and UTC-4 in summer.
  assert.equal(next("0 9 * * *", "America/New_York", "2026-01-10T20:00:00Z"), "2026-01-11T14:00:00.000Z");
  assert.equal(next("0 9 * * *", "America/New_York", "2026-07-10T20:00:00Z"), "2026-07-11T13:00:00.000Z");
});

test("create and update set the first run from the expression and timezone", async () => {
  const created = await request("POST", `/api/queues/${queueId}/scheduled`, { name: "yearly", cronExpression: "0 0 1 1 *" });
  assert.equal(created.status, 201);
  assert.equal(created.body.nextRunAt, `${new Date().getUTCFullYear() + 1}-01-01T00:00:00.000Z`);

  const updated = await request("PUT", `/api/scheduled/${created.body.id}`, { timezone: "Asia/Kolkata" });
  assert.match(updated.body.nextRunAt, /-12-31T18:30:00\.000Z$/);
  assert.equal(updated.body.cronExpression, "0 0 1 1 *", "fields that were not sent are kept");
  assert.equal(updated.body.name, "yearly");
});

test("invalid schedules are rejected with a reason", async () => {
  for (const [body, reason] of [
    [{ cronExpression: "61 * * * *" }, /Invalid cron expression/],
    [{ cronExpression: "* * * *" }, /five fields/],
    [{ cronExpression: "0 0 * * *", timezone: "Mars/Olympus" }, /Unknown timezone/],
    [{ cronExpression: "0 0 30 2 *" }, /Invalid cron expression/],
  ] as const) {
    const response = await request("POST", `/api/queues/${queueId}/scheduled`, { name: "bad", ...body });
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.match(response.body.message, reason);
  }
});

test("a due schedule fires once with several API instances, then waits for its next time", async () => {
  const [schedule] = await t.db
    .insert(scheduledJobs)
    .values({ queueId, name: "due", cronExpression: "0 0 1 1 *", nextRunAt: new Date(Date.now() - 1000) })
    .returning();
  const fired = await Promise.all(Array.from({ length: 5 }, () => runDueSchedules(t.db)));
  assert.equal(fired.reduce((a, b) => a + b, 0), 1);
  assert.equal((await t.db.select().from(jobs).where(eq(jobs.scheduledJobId, schedule!.id))).length, 1);
  const [after] = await t.db.select().from(scheduledJobs).where(eq(scheduledJobs.id, schedule!.id));
  assert.equal(after!.nextRunAt!.getUTCMonth(), 0, "a yearly schedule does not become hourly");
});

test("enabling a schedule does not fire the runs it missed", async () => {
  const [schedule] = await t.db
    .insert(scheduledJobs)
    .values({ queueId, name: "paused", cronExpression: "0 0 1 1 *", enabled: false, nextRunAt: new Date(Date.now() - 86_400_000) })
    .returning();
  const { body } = await request("POST", `/api/scheduled/${schedule!.id}/toggle`);
  assert.equal(body.enabled, true);
  assert.ok(new Date(body.nextRunAt).getTime() > Date.now());
  assert.equal(await runDueSchedules(t.db), 0);
});

test("delayed jobs are queued when due, and not while a dependency is open", async () => {
  const open = await addJob(t.db, queueId);
  const due = await addJob(t.db, queueId, { status: "scheduled", runAt: new Date(Date.now() - 1000) });
  await addJob(t.db, queueId, { status: "scheduled", runAt: new Date(Date.now() + 60_000) });
  await addJob(t.db, queueId, { status: "scheduled", runAt: new Date(Date.now() - 1000), dependsOn: [open.id] });
  assert.equal(await promoteScheduledJobs(t.db), 1);
  const [row] = await t.db.select().from(jobs).where(eq(jobs.id, due.id));
  assert.equal(row!.status, "queued");
});
