// @ts-nocheck
import { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { z } from "zod";
import { db } from "../db";
import { jobs, jobExecutions, jobLogs, queues, batchJobs, deadLetterQueue } from "../db/schema";
import { eq, sql, and, inArray, desc, asc, gte, lte, ilike, count } from "drizzle-orm";
import { authenticate } from "../middleware/auth";
import { v4 as uuidv4 } from "uuid";
import { wsManager } from "../websocket/wsManager";

// ─── Validation Schemas ───────────────────────────────────────────────────────

const createJobSchema = z.object({
  name: z.string().min(1).max(200),
  payload: z.record(z.unknown()).default({}),
  priority: z.number().int().min(1).max(10).default(5),
  maxAttempts: z.number().int().min(1).max(20).default(3),
  runAt: z.string().datetime().optional(), // ISO string, defaults to now
  idempotencyKey: z.string().max(200).optional(),
  tags: z.array(z.string()).optional(),
  dependsOn: z.array(z.string().uuid()).optional(),
  metadata: z.record(z.unknown()).optional(),
});

const createDelayedJobSchema = createJobSchema.extend({
  delayMs: z.number().int().min(1),
});

const createRecurringJobSchema = createJobSchema.extend({
  cronExpression: z.string().min(1),
  timezone: z.string().default("UTC"),
});

const createBatchSchema = z.object({
  name: z.string().min(1),
  jobs: z.array(createJobSchema).min(1).max(10000),
});

const jobFilterSchema = z.object({
  status: z.string().optional(),
  page: z.string().default("1"),
  limit: z.string().default("20"),
  sortBy: z.enum(["createdAt", "runAt", "priority"]).default("createdAt"),
  sortDir: z.enum(["asc", "desc"]).default("desc"),
  name: z.string().optional(),
});

export async function jobsRoutes(app: FastifyInstance) {
  // ── GET /api/queues/:queueId/jobs ─────────────────────────────────────────
  app.get("/queues/:queueId/jobs", { preHandler: authenticate }, async (
    request: FastifyRequest<{ Params: { queueId: string }; Querystring: z.infer<typeof jobFilterSchema> }>,
    reply
  ) => {
    const { queueId } = request.params;
    const { status, page, limit: limitStr, sortBy, sortDir, name } = jobFilterSchema.parse(request.query);

    const pageNum = parseInt(page);
    const limit = Math.min(parseInt(limitStr), 100);
    const offset = (pageNum - 1) * limit;

    const conditions = [eq(jobs.queueId, queueId)];
    if (status) conditions.push(eq(jobs.status, status));
    if (name) conditions.push(ilike(jobs.name, `%${name}%`));

    const orderBy = sortDir === "asc" ? asc(jobs[sortBy as keyof typeof jobs] as any) : desc(jobs[sortBy as keyof typeof jobs] as any);

    const [jobList, [{ total }]] = await Promise.all([
      db.select().from(jobs).where(and(...conditions)).orderBy(orderBy).limit(limit).offset(offset),
      db.select({ total: count() }).from(jobs).where(and(...conditions)),
    ]);

    return {
      data: jobList,
      pagination: {
        page: pageNum,
        limit,
        total: Number(total),
        pages: Math.ceil(Number(total) / limit),
      },
    };
  });

  // ── POST /api/queues/:queueId/jobs — Immediate ────────────────────────────
  app.post("/queues/:queueId/jobs", { preHandler: authenticate }, async (
    request: FastifyRequest<{ Params: { queueId: string } }>,
    reply
  ) => {
    const { queueId } = request.params;
    const body = createJobSchema.parse(request.body);

    // Check queue exists
    const [queue] = await db.select().from(queues).where(eq(queues.id, queueId)).limit(1);
    if (!queue) return reply.code(404).send({ error: "Queue not found" });

    // Idempotency check
    if (body.idempotencyKey) {
      const existing = await db.select().from(jobs)
        .where(and(eq(jobs.queueId, queueId), eq(jobs.idempotencyKey, body.idempotencyKey)))
        .limit(1);
      if (existing.length > 0) {
        return reply.code(200).send({ ...existing[0], _idempotent: true });
      }
    }

    // Workflow dependency check
    if (body.dependsOn && body.dependsOn.length > 0) {
      const depJobs = await db.select({ id: jobs.id, status: jobs.status })
        .from(jobs)
        .where(inArray(jobs.id, body.dependsOn));

      const incomplete = depJobs.filter((j) => j.status !== "completed");
      if (incomplete.length > 0) {
        // Schedule instead of immediate queue
        const [job] = await db
          .insert(jobs)
          .values({
            queueId,
            name: body.name,
            payload: body.payload as any,
            priority: body.priority,
            maxAttempts: body.maxAttempts,
            status: "scheduled",
            dependsOn: body.dependsOn,
            idempotencyKey: body.idempotencyKey,
            tags: body.tags,
            metadata: body.metadata as any,
          })
          .returning();

        wsManager.broadcast({ type: "job:created", data: job });
        return reply.code(202).send({ ...job, message: "Job scheduled pending dependencies" });
      }
    }

    const runAt = body.runAt ? new Date(body.runAt) : new Date();

    const [job] = await db
      .insert(jobs)
      .values({
        queueId,
        name: body.name,
        payload: body.payload as any,
        priority: body.priority,
        maxAttempts: body.maxAttempts,
        runAt,
        status: "queued",
        idempotencyKey: body.idempotencyKey,
        tags: body.tags,
        dependsOn: body.dependsOn ?? [],
        metadata: body.metadata as any,
      })
      .returning();

    wsManager.broadcast({ type: "job:created", data: job });
    return reply.code(201).send(job);
  });

  // ── POST /api/queues/:queueId/jobs/delayed ────────────────────────────────
  app.post("/queues/:queueId/jobs/delayed", { preHandler: authenticate }, async (
    request: FastifyRequest<{ Params: { queueId: string } }>,
    reply
  ) => {
    const { queueId } = request.params;
    const body = createDelayedJobSchema.parse(request.body);
    const runAt = new Date(Date.now() + body.delayMs);

    const [job] = await db
      .insert(jobs)
      .values({
        queueId,
        name: body.name,
        payload: body.payload as any,
        priority: body.priority,
        maxAttempts: body.maxAttempts,
        runAt,
        scheduledAt: new Date(),
        status: "scheduled",
        idempotencyKey: body.idempotencyKey,
        tags: body.tags,
        metadata: body.metadata as any,
      })
      .returning();

    wsManager.broadcast({ type: "job:created", data: job });
    return reply.code(201).send(job);
  });

  // ── POST /api/queues/:queueId/jobs/batch ──────────────────────────────────
  app.post("/queues/:queueId/jobs/batch", { preHandler: authenticate }, async (
    request: FastifyRequest<{ Params: { queueId: string } }>,
    reply
  ) => {
    const { queueId } = request.params;
    const body = createBatchSchema.parse(request.body);

    const [queue] = await db.select().from(queues).where(eq(queues.id, queueId)).limit(1);
    if (!queue) return reply.code(404).send({ error: "Queue not found" });

    const batchId = uuidv4();

    // Create batch record
    const [batch] = await db
      .insert(batchJobs)
      .values({ queueId, name: body.name, totalJobs: body.jobs.length, batchId })
      .returning();

    // Bulk insert all jobs
    const jobValues = body.jobs.map((j) => ({
      queueId,
      batchId,
      name: j.name,
      payload: j.payload as any,
      priority: j.priority,
      maxAttempts: j.maxAttempts,
      runAt: j.runAt ? new Date(j.runAt) : new Date(),
      status: "queued" as const,
      idempotencyKey: j.idempotencyKey,
      tags: j.tags,
      metadata: j.metadata as any,
    }));

    const createdJobs = await db.insert(jobs).values(jobValues).returning({ id: jobs.id });

    wsManager.broadcast({ type: "batch:created", data: { batch, jobCount: createdJobs.length } });

    return reply.code(201).send({
      batchId,
      totalJobs: createdJobs.length,
      message: `Enqueued ${createdJobs.length} jobs`,
    });
  });

  // ── GET /api/jobs/:id ─────────────────────────────────────────────────────
  app.get("/jobs/:id", { preHandler: authenticate }, async (
    request: FastifyRequest<{ Params: { id: string } }>,
    reply
  ) => {
    const [job] = await db.select().from(jobs).where(eq(jobs.id, request.params.id)).limit(1);
    if (!job) return reply.code(404).send({ error: "Not Found" });
    return job;
  });

  // ── DELETE /api/jobs/:id — cancel ────────────────────────────────────────
  app.delete("/jobs/:id", { preHandler: authenticate }, async (
    request: FastifyRequest<{ Params: { id: string } }>,
    reply
  ) => {
    const [job] = await db.select({ status: jobs.status }).from(jobs).where(eq(jobs.id, request.params.id)).limit(1);
    if (!job) return reply.code(404).send({ error: "Not Found" });

    if (["running", "claimed"].includes(job.status)) {
      return reply.code(409).send({ error: "Cannot cancel a running job" });
    }

    await db.update(jobs).set({ status: "cancelled", updatedAt: new Date() }).where(eq(jobs.id, request.params.id));
    wsManager.broadcast({ type: "job:cancelled", data: { id: request.params.id } });
    return reply.code(204).send();
  });

  // ── POST /api/jobs/:id/retry ──────────────────────────────────────────────
  app.post("/jobs/:id/retry", { preHandler: authenticate }, async (
    request: FastifyRequest<{ Params: { id: string } }>,
    reply
  ) => {
    const [job] = await db.select().from(jobs).where(eq(jobs.id, request.params.id)).limit(1);
    if (!job) return reply.code(404).send({ error: "Not Found" });

    if (!["failed", "dead", "cancelled"].includes(job.status)) {
      return reply.code(409).send({ error: "Job is not in a retryable state" });
    }

    const [updated] = await db
      .update(jobs)
      .set({
        status: "queued",
        runAt: new Date(),
        errorMessage: null,
        errorStack: null,
        claimedAt: null,
        startedAt: null,
        completedAt: null,
        failedAt: null,
        workerId: null,
        updatedAt: new Date(),
      })
      .where(eq(jobs.id, request.params.id))
      .returning();

    wsManager.broadcast({ type: "job:requeued", data: updated });
    return updated;
  });

  // ── GET /api/jobs/:id/logs ────────────────────────────────────────────────
  app.get("/jobs/:id/logs", { preHandler: authenticate }, async (
    request: FastifyRequest<{ Params: { id: string }; Querystring: { level?: string; limit?: string } }>,
    reply
  ) => {
    const { id } = request.params;
    const limit = Math.min(parseInt(request.query.limit ?? "100"), 500);
    const conditions = [eq(jobLogs.jobId, id)];
    if (request.query.level) conditions.push(eq(jobLogs.level, request.query.level));

    const logs = await db
      .select()
      .from(jobLogs)
      .where(and(...conditions))
      .orderBy(asc(jobLogs.loggedAt))
      .limit(limit);

    return logs;
  });

  // ── GET /api/jobs/:id/executions ──────────────────────────────────────────
  app.get("/jobs/:id/executions", { preHandler: authenticate }, async (
    request: FastifyRequest<{ Params: { id: string } }>,
    reply
  ) => {
    const executions = await db
      .select()
      .from(jobExecutions)
      .where(eq(jobExecutions.jobId, request.params.id))
      .orderBy(desc(jobExecutions.attemptNumber));

    return executions;
  });
}
