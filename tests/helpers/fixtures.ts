import { randomUUID } from "node:crypto";
import pino from "pino";
import type { OrgRole } from "@job-scheduler/shared";
import {
  apiKeyColumns,
  generateApiKey,
  jobs,
  organizations,
  orgMembers,
  projects,
  queues,
  users,
  workers,
  type Db,
  type Job,
  type NewJob,
  type NewQueue,
  type Queue,
} from "@job-scheduler/shared/db";
import { buildApp, type App, type AppOptions } from "../../packages/api/src/app";
import { Executor } from "../../packages/worker/src/executor";
import { HandlerRegistry, type JobHandler } from "../../packages/worker/src/handlers";

export const silentLog = pino({ level: "silent" });

export interface Tenant {
  orgId: string;
  projectId: string;
  apiKey: string;
  userId: string;
  email: string;
}

export async function createUser(db: Db, orgId: string, role: OrgRole): Promise<{ userId: string; email: string }> {
  const email = `${randomUUID()}@test.dev`;
  const [user] = await db.insert(users).values({ email, name: "Test User", passwordHash: "unused" }).returning();
  await db.insert(orgMembers).values({ orgId, userId: user!.id, role });
  return { userId: user!.id, email };
}

/** An organisation with an owner and one project. */
export async function createTenant(db: Db): Promise<Tenant> {
  const apiKey = generateApiKey();
  const [org] = await db.insert(organizations).values({ name: "Org", slug: randomUUID() }).returning();
  const [project] = await db
    .insert(projects)
    .values({ orgId: org!.id, name: "Project", slug: "project", ...apiKeyColumns(apiKey) })
    .returning();
  return { orgId: org!.id, projectId: project!.id, apiKey, ...(await createUser(db, org!.id, "owner")) };
}

export async function createQueue(db: Db, projectId: string, values: Partial<NewQueue> = {}): Promise<Queue> {
  const [queue] = await db
    .insert(queues)
    .values({ projectId, name: `q-${randomUUID().slice(0, 8)}`, ...values })
    .returning();
  return queue!;
}

export async function addJob(db: Db, queueId: string, values: Partial<NewJob> = {}): Promise<Job> {
  const [job] = await db.insert(jobs).values({ queueId, name: "test", ...values }).returning();
  return job!;
}

export async function createWorker(db: Db, projectId: string, values: Partial<typeof workers.$inferInsert> = {}): Promise<string> {
  const [worker] = await db.insert(workers).values({ projectId, hostname: "test-worker", pid: 1, ...values }).returning();
  return worker!.id;
}

/** An executor whose handler is a plain function. Jobs created by addJob are named "test". */
export function createExecutor(db: Db, projectId: string, workerId: string, handler: JobHandler): Executor {
  return new Executor({ db, workerId, projectId, handlers: new HandlerRegistry({ test: handler }), log: silentLog });
}

export interface TestApi extends App {
  /** Sends a request as a user. Pass null for no token. */
  as: (user: { userId: string; email: string } | null) => (
    method: "GET" | "POST" | "PUT" | "DELETE",
    url: string,
    body?: object
  ) => Promise<{ status: number; body: any }>;
}

export async function createApi(db: Db, options: Partial<AppOptions> = {}): Promise<TestApi> {
  const built = await buildApp({
    db,
    model: null,
    modelName: "test-model",
    jwtSecret: "test-secret-that-is-long-enough-for-hs256",
    rateLimitPerMinute: 1_000_000,
    ...options,
  });
  await built.app.ready();
  return {
    ...built,
    as: (user) => async (method, url, body) => {
      const token = user && built.app.jwt.sign({ id: user.userId, email: user.email, name: "Test User" });
      const response = await built.app.inject({
        method,
        url,
        headers: token ? { authorization: `Bearer ${token}` } : {},
        ...(body ? { payload: body } : {}),
      });
      return { status: response.statusCode, body: response.body ? response.json() : null };
    },
  };
}

export async function until<T>(check: () => Promise<T | false | null | undefined>, timeoutMs = 15_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Condition not met within ${timeoutMs}ms`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
