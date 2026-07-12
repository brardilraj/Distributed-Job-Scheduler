// @ts-nocheck
import { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { db } from "../db";
import { workers, workerHeartbeats, jobs } from "../db/schema";
import { eq, sql, lt } from "drizzle-orm";
import { authenticate, authenticateApiKey } from "../middleware/auth";

export async function workersRoutes(app: FastifyInstance) {
  // POST /api/workers/register — called by worker on startup
  app.post("/workers/register", { preHandler: authenticateApiKey }, async (request, reply) => {
    const schema = z.object({
      hostname: z.string(),
      pid: z.number().int(),
      concurrency: z.number().int().min(1).max(100).default(5),
      queues: z.array(z.string()).default(["default"]),
      metadata: z.record(z.unknown()).optional(),
    });

    const body = schema.parse(request.body);
    const project = (request as any).project;

    const [worker] = await db
      .insert(workers)
      .values({
        projectId: project.id,
        hostname: body.hostname,
        pid: body.pid,
        concurrency: body.concurrency,
        queues: body.queues,
        status: "idle",
        metadata: body.metadata as any,
        lastHeartbeat: new Date(),
      })
      .returning();

    return reply.code(201).send(worker);
  });

  // POST /api/workers/:id/heartbeat
  app.post("/workers/:id/heartbeat", { preHandler: authenticateApiKey }, async (
    request: FastifyRequest<{ Params: { id: string } }>,
    reply
  ) => {
    const schema = z.object({
      currentJobs: z.number().int().min(0).default(0),
      status: z.enum(["idle", "busy", "draining"]).default("idle"),
      memoryMb: z.number().optional(),
      cpuPercent: z.number().optional(),
    });

    const body = schema.parse(request.body);
    const now = new Date();

    await Promise.all([
      db.update(workers).set({
        lastHeartbeat: now,
        currentJobs: body.currentJobs,
        status: body.status,
      }).where(eq(workers.id, request.params.id)),

      db.insert(workerHeartbeats).values({
        workerId: request.params.id,
        currentJobs: body.currentJobs,
        memoryMb: body.memoryMb,
        cpuPercent: body.cpuPercent,
        recordedAt: now,
      }),
    ]);

    return { ok: true, timestamp: now };
  });

  // POST /api/workers/:id/deregister — graceful shutdown
  app.post("/workers/:id/deregister", { preHandler: authenticateApiKey }, async (
    request: FastifyRequest<{ Params: { id: string } }>,
    reply
  ) => {
    await db.update(workers).set({ status: "offline" }).where(eq(workers.id, request.params.id));

    // Release any claimed/running jobs back to queued
    await db.update(jobs).set({
      status: "queued",
      workerId: null,
      claimedAt: null,
      startedAt: null,
      updatedAt: new Date(),
    }).where(sql`worker_id = ${request.params.id} AND status IN ('claimed', 'running')`);

    return { ok: true };
  });

  // GET /api/projects/:projectId/workers
  app.get("/projects/:projectId/workers", { preHandler: authenticate }, async (
    request: FastifyRequest<{ Params: { projectId: string } }>,
    reply
  ) => {
    const workerList = await db
      .select()
      .from(workers)
      .where(eq(workers.projectId, request.params.projectId));

    // Mark stale workers offline (no heartbeat in 30s)
    const staleThreshold = new Date(Date.now() - 30000);
    const enriched = workerList.map((w) => ({
      ...w,
      isStale: w.lastHeartbeat ? w.lastHeartbeat < staleThreshold : true,
    }));

    return enriched;
  });

  // GET /api/workers/:id
  app.get("/workers/:id", { preHandler: authenticate }, async (
    request: FastifyRequest<{ Params: { id: string } }>,
    reply
  ) => {
    const [worker] = await db.select().from(workers).where(eq(workers.id, request.params.id)).limit(1);
    if (!worker) return reply.code(404).send({ error: "Not Found" });

    // Recent heartbeat metrics
    const recentHeartbeats = await db
      .select()
      .from(workerHeartbeats)
      .where(eq(workerHeartbeats.workerId, request.params.id))
      .orderBy(sql`recorded_at DESC`)
      .limit(60);

    return { ...worker, recentHeartbeats };
  });
}
