// @ts-nocheck
import { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { z } from "zod";
import { db } from "../db";
import { queues, retryPolicies, jobs } from "../db/schema";
import { eq, sql, and, count } from "drizzle-orm";
import { authenticate } from "../middleware/auth";

const createQueueSchema = z.object({
  name: z.string().min(1).max(100).regex(/^[a-z0-9_-]+$/),
  description: z.string().max(500).optional(),
  priority: z.number().int().min(1).max(10).default(5),
  concurrencyLimit: z.number().int().min(1).max(1000).default(10),
  rateLimitCount: z.number().int().min(1).optional(),
  rateLimitWindowMs: z.number().int().min(1000).optional(),
  retryPolicyId: z.string().uuid().optional(),
  shardKey: z.string().optional(),
  deadLetterQueueEnabled: z.boolean().default(true),
});

const updateQueueSchema = createQueueSchema.partial();

export async function queuesRoutes(app: FastifyInstance) {
  // GET /api/projects/:projectId/queues
  app.get("/projects/:projectId/queues", { preHandler: authenticate }, async (
    request: FastifyRequest<{ Params: { projectId: string }; Querystring: { page?: string; limit?: string } }>,
    reply
  ) => {
    const { projectId } = request.params;
    const page = parseInt(request.query.page ?? "1");
    const limit = Math.min(parseInt(request.query.limit ?? "20"), 100);
    const offset = (page - 1) * limit;

    const queueList = await db
      .select({
        id: queues.id,
        name: queues.name,
        description: queues.description,
        priority: queues.priority,
        concurrencyLimit: queues.concurrencyLimit,
        paused: queues.paused,
        shardKey: queues.shardKey,
        createdAt: queues.createdAt,
      })
      .from(queues)
      .where(eq(queues.projectId, projectId))
      .limit(limit)
      .offset(offset);

    // Enrich with job counts
    const enriched = await Promise.all(
      queueList.map(async (q) => {
        const [stats] = await db
          .select({
            total: count(),
            queued: sql<number>`count(*) filter (where status = 'queued')`,
            running: sql<number>`count(*) filter (where status = 'running')`,
            completed: sql<number>`count(*) filter (where status = 'completed')`,
            failed: sql<number>`count(*) filter (where status = 'failed')`,
            dead: sql<number>`count(*) filter (where status = 'dead')`,
          })
          .from(jobs)
          .where(eq(jobs.queueId, q.id));

        return { ...q, stats };
      })
    );

    return { data: enriched, page, limit };
  });

  // POST /api/projects/:projectId/queues
  app.post("/projects/:projectId/queues", { preHandler: authenticate }, async (
    request: FastifyRequest<{ Params: { projectId: string } }>,
    reply
  ) => {
    const body = createQueueSchema.parse(request.body);
    const [queue] = await db
      .insert(queues)
      .values({ ...body, projectId: request.params.projectId })
      .returning();
    return reply.code(201).send(queue);
  });

  // GET /api/queues/:id
  app.get("/queues/:id", { preHandler: authenticate }, async (
    request: FastifyRequest<{ Params: { id: string } }>,
    reply
  ) => {
    const [queue] = await db
      .select()
      .from(queues)
      .where(eq(queues.id, request.params.id))
      .limit(1);
    if (!queue) return reply.code(404).send({ error: "Not Found" });

    const [stats] = await db
      .select({
        total: count(),
        queued: sql<number>`count(*) filter (where status = 'queued')`,
        scheduled: sql<number>`count(*) filter (where status = 'scheduled')`,
        running: sql<number>`count(*) filter (where status = 'running')`,
        completed: sql<number>`count(*) filter (where status = 'completed')`,
        failed: sql<number>`count(*) filter (where status = 'failed')`,
        dead: sql<number>`count(*) filter (where status = 'dead')`,
        cancelled: sql<number>`count(*) filter (where status = 'cancelled')`,
      })
      .from(jobs)
      .where(eq(jobs.queueId, request.params.id));

    return { ...queue, stats };
  });

  // PUT /api/queues/:id
  app.put("/queues/:id", { preHandler: authenticate }, async (
    request: FastifyRequest<{ Params: { id: string } }>,
    reply
  ) => {
    const body = updateQueueSchema.parse(request.body);
    const [updated] = await db
      .update(queues)
      .set({ ...body, updatedAt: new Date() })
      .where(eq(queues.id, request.params.id))
      .returning();
    if (!updated) return reply.code(404).send({ error: "Not Found" });
    return updated;
  });

  // DELETE /api/queues/:id
  app.delete("/queues/:id", { preHandler: authenticate }, async (
    request: FastifyRequest<{ Params: { id: string } }>,
    reply
  ) => {
    await db.delete(queues).where(eq(queues.id, request.params.id));
    return reply.code(204).send();
  });

  // POST /api/queues/:id/pause
  app.post("/queues/:id/pause", { preHandler: authenticate }, async (
    request: FastifyRequest<{ Params: { id: string } }>,
    reply
  ) => {
    await db.update(queues).set({ paused: true, updatedAt: new Date() }).where(eq(queues.id, request.params.id));
    return { message: "Queue paused" };
  });

  // POST /api/queues/:id/resume
  app.post("/queues/:id/resume", { preHandler: authenticate }, async (
    request: FastifyRequest<{ Params: { id: string } }>,
    reply
  ) => {
    await db.update(queues).set({ paused: false, updatedAt: new Date() }).where(eq(queues.id, request.params.id));
    return { message: "Queue resumed" };
  });

  // GET /api/queues/:id/stats — throughput metrics
  app.get("/queues/:id/stats", { preHandler: authenticate }, async (
    request: FastifyRequest<{ Params: { id: string }; Querystring: { window?: string } }>,
    reply
  ) => {
    const windowHours = parseInt(request.query.window ?? "24");
    const windowInterval = `${windowHours} hours`;

    const [throughput] = await db.execute(sql`
      SELECT
        count(*) filter (where status = 'completed' and completed_at > now() - interval ${windowInterval}) as completed_last_window,
        count(*) filter (where status = 'failed' and failed_at > now() - interval ${windowInterval}) as failed_last_window,
        avg(elapsed_ms) filter (where status = 'completed' and elapsed_ms is not null) as avg_duration_ms,
        percentile_cont(0.5) within group (order by elapsed_ms) filter (where status = 'completed') as p50_ms,
        percentile_cont(0.95) within group (order by elapsed_ms) filter (where status = 'completed') as p95_ms,
        percentile_cont(0.99) within group (order by elapsed_ms) filter (where status = 'completed') as p99_ms
      FROM jobs
      WHERE queue_id = ${request.params.id}
    `);

    return throughput;
  });

  // GET /api/projects/:projectId/retry-policies
  app.get("/projects/:projectId/retry-policies", { preHandler: authenticate }, async (
    request: FastifyRequest<{ Params: { projectId: string } }>,
    reply
  ) => {
    const policies = await db.select().from(retryPolicies).where(eq(retryPolicies.projectId, request.params.projectId));
    return policies;
  });

  // POST /api/projects/:projectId/retry-policies
  app.post("/projects/:projectId/retry-policies", { preHandler: authenticate }, async (
    request: FastifyRequest<{ Params: { projectId: string } }>,
    reply
  ) => {
    const schema = z.object({
      name: z.string().min(1),
      strategy: z.enum(["fixed", "linear", "exponential"]),
      maxAttempts: z.number().int().min(1).max(20).default(3),
      initialDelayMs: z.number().int().min(100).default(1000),
      maxDelayMs: z.number().int().max(3600000).default(60000),
      multiplier: z.number().min(1).max(10).default(2),
      jitter: z.boolean().default(true),
    });
    const body = schema.parse(request.body);
    const [policy] = await db
      .insert(retryPolicies)
      .values({ ...body, projectId: request.params.projectId })
      .returning();
    return reply.code(201).send(policy);
  });
}
