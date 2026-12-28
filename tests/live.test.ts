import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { and, eq } from "drizzle-orm";
import type { JobFlowEvent } from "@job-scheduler/shared";
import { orgMembers } from "@job-scheduler/shared/db";
import type { TokenUser } from "../packages/api/src/middleware/auth";
import { CLOSE_UNAUTHORIZED, startLiveUpdates } from "../packages/api/src/realtime/liveUpdates";
import { claimJobs } from "../packages/worker/src/claim";
import { testDatabase, type TestDatabase } from "./helpers/database";
import { createApi, createExecutor, createQueue, createTenant, createWorker, until, type Tenant, type TestApi } from "./helpers/fixtures";

let t: TestDatabase;
let api: TestApi;
let stop: () => Promise<void>;
let url: string;
let mine: Tenant;
let other: Tenant;
before(async () => {
  t = await testDatabase("live");
  api = await createApi(t.db);
  stop = await startLiveUpdates({
    server: api.app.server,
    client: t.client,
    db: t.db,
    verifyToken: (token) => api.app.jwt.verify<TokenUser & { exp?: number }>(token),
    log: api.app.log,
  });
  await api.app.listen({ port: 0, host: "127.0.0.1" });
  url = `ws://127.0.0.1:${(api.app.server.address() as AddressInfo).port}/ws`;
  mine = await createTenant(t.db);
  other = await createTenant(t.db);
});
after(async () => {
  await stop();
  await api.app.close();
  await t.drop();
});

interface Connection {
  socket: WebSocket;
  received: (JobFlowEvent | { type: "ready" })[];
  closed: Promise<number>;
}
async function connect(message?: object | string): Promise<Connection> {
  const socket = new WebSocket(url);
  const received: Connection["received"] = [];
  socket.onmessage = (e) => received.push(JSON.parse(String(e.data)));
  const closed = new Promise<number>((resolve) => (socket.onclose = (e) => resolve(e.code)));
  await new Promise((resolve) => (socket.onopen = resolve));
  if (message !== undefined) socket.send(typeof message === "string" ? message : JSON.stringify(message));
  return { socket, received, closed };
}
const signIn = (user: Tenant, projectId: string) => ({
  type: "auth",
  token: api.app.jwt.sign({ id: user.userId, email: user.email, name: "Test" }),
  projectId,
});

test("a project member sees the whole life of a job, and nobody else sees any of it", async () => {
  const member = await connect(signIn(mine, mine.projectId));
  const outsider = await connect(signIn(other, other.projectId));
  const anonymous = await connect();
  await until(async () => member.received.length > 0 && outsider.received.length > 0);

  const queue = await createQueue(t.db, mine.projectId);
  await api.as(mine)("POST", `/api/queues/${queue.id}/jobs`, { name: "test", maxAttempts: 1, payload: { secret: "s3cret" } });
  const workerId = await createWorker(t.db, mine.projectId);
  const executor = createExecutor(t.db, mine.projectId, workerId, async () => {
    throw new Error("boom");
  });
  for (const job of await claimJobs(t.db, { workerId, projectId: mine.projectId, queueNames: null, slots: 1 })) await executor.run(job);

  await until(async () => member.received.some((e) => e.type === "job.dead"));
  assert.deepEqual(member.received.map((e) => e.type), ["ready", "job.created", "job.started", "job.dead"]);
  assert.ok(!JSON.stringify(member.received).includes("s3cret"), "events carry IDs, not payloads");
  assert.deepEqual(outsider.received.map((e) => e.type), ["ready"]);
  assert.deepEqual(anonymous.received, []);
  for (const c of [member, outsider, anonymous]) c.socket.close();
});

test("a bad token, another project or a malformed message closes the connection", async () => {
  for (const message of [{ ...signIn(mine, mine.projectId), token: "x.y.z" }, signIn(other, mine.projectId), "not json"]) {
    const { closed, received } = await connect(message);
    assert.equal(await closed, CLOSE_UNAUTHORIZED);
    assert.deepEqual(received, []);
  }
});

test("a user removed from the organisation cannot sign in again", async () => {
  const guest = await createTenant(t.db);
  await t.db.insert(orgMembers).values({ orgId: mine.orgId, userId: guest.userId, role: "viewer" });
  const first = await connect(signIn(guest, mine.projectId));
  await until(async () => first.received.length === 1);
  await t.db.delete(orgMembers).where(and(eq(orgMembers.orgId, mine.orgId), eq(orgMembers.userId, guest.userId)));
  assert.equal(await (await connect(signIn(guest, mine.projectId))).closed, CLOSE_UNAUTHORIZED);
  first.socket.close();
});
