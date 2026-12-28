import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import type { AddressInfo } from "node:net";
import http from "node:http";
import path from "node:path";
import { after, before, test } from "node:test";
import { asc, eq } from "drizzle-orm";
import { jobExecutions, jobs, workers } from "@job-scheduler/shared/db";
import { recoverStaleJobs } from "../packages/api/src/services/maintenance";
import { testDatabase, type TestDatabase } from "./helpers/database";
import { addJob, createApi, createQueue, createTenant, until, type Tenant, type TestApi } from "./helpers/fixtures";

// Real worker processes against a real API. Only the timeouts are shorter.
const STALE_MS = 1500;
let t: TestDatabase;
let api: TestApi;
let tenant: Tenant;
let apiUrl: string;
let target: http.Server;
let targetUrl: string;
let answer = false;
const children: ChildProcess[] = [];

before(async () => {
  t = await testDatabase("process");
  api = await createApi(t.db, { staleTimeoutMs: STALE_MS });
  await api.app.listen({ port: 0, host: "127.0.0.1" });
  apiUrl = `http://127.0.0.1:${(api.app.server.address() as AddressInfo).port}`;
  tenant = await createTenant(t.db);
  target = http.createServer((_req, res) => void (answer && res.end('{"ok":true}')));
  await new Promise<void>((resolve) => target.listen(0, "127.0.0.1", resolve));
  targetUrl = `http://127.0.0.1:${(target.address() as AddressInfo).port}/`;
});
after(async () => {
  for (const child of children) child.kill("SIGKILL");
  target.closeAllConnections();
  target.close();
  await api.app.close();
  await t.drop();
});

function startWorker(args: string[], env: Record<string, string> = {}) {
  // `node --import tsx` and not the tsx command, so that kill() hits the worker itself.
  const child = spawn(process.execPath, ["--import", "tsx", path.resolve(__dirname, "../packages/worker/src/index.ts"), ...args], {
    env: {
      ...process.env,
      DATABASE_URL: t.url,
      API_URL: apiUrl,
      PROJECT_API_KEY: tenant.apiKey,
      WORKER_QUEUES: "",
      WORKER_POLL_INTERVAL_MS: "100",
      WORKER_HEARTBEAT_INTERVAL_MS: "300",
      WORKER_STALE_TIMEOUT_MS: String(STALE_MS),
      ALLOW_PRIVATE_NETWORK_TARGETS: "true",
      NODE_ENV: "production",
      ...env,
    },
  });
  children.push(child);
  let output = "";
  child.stdout!.on("data", (d) => (output += d));
  child.stderr!.on("data", (d) => (output += d));
  return { child, output: () => output, exit: new Promise<number | null>((resolve) => child.on("exit", resolve)) };
}

test("killing a worker in the middle of a job leads to the job being finished by another one", async () => {
  const queue = await createQueue(t.db, tenant.projectId);
  const job = await addJob(t.db, queue.id, { name: "http-request", payload: { url: targetUrl, method: "GET" } });
  const reload = async () => (await t.db.select().from(jobs).where(eq(jobs.id, job.id)))[0]!;

  const first = startWorker(["--name", "first", "--concurrency", "7"]);
  await until(async () => (await reload()).status === "running", 30_000);
  const [registered] = await t.db.select().from(workers).where(eq(workers.hostname, "first"));
  assert.equal(registered!.concurrency, 7, "the command line flags are used");
  first.child.kill("SIGKILL");
  await first.exit;
  assert.equal((await reload()).status, "running", "nobody told the database");

  answer = true;
  startWorker(["--name", "second"]);
  await until(async () => (await recoverStaleJobs(t.db, STALE_MS)).requeued.includes(job.id));
  const done = await until(async () => {
    const row = await reload();
    return row.status === "completed" && row;
  }, 30_000);
  assert.equal(done.attemptCount, 2);

  const executions = await t.db
    .select({ status: jobExecutions.status, worker: workers.hostname, error: jobExecutions.errorMessage })
    .from(jobExecutions)
    .innerJoin(workers, eq(jobExecutions.workerId, workers.id))
    .where(eq(jobExecutions.jobId, job.id))
    .orderBy(asc(jobExecutions.attemptNumber));
  assert.deepEqual(executions.map((e) => [e.worker, e.status]), [["first", "failed"], ["second", "completed"]]);
  assert.match(executions[0]!.error!, /^Worker lost/);
});

test("a worker with a wrong key exits and gives the real reason", async () => {
  const worker = startWorker([], { PROJECT_API_KEY: "jf_wrong" });
  assert.equal(await worker.exit, 1);
  assert.match(worker.output(), /rejected PROJECT_API_KEY \(HTTP 401\)/);
  assert.doesNotMatch(worker.output(), /cannot reach|not reachable/);
});
