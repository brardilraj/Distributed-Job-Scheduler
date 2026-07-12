// @ts-nocheck
import { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { db } from "../db";
import { deadLetterQueue, jobs, queues } from "../db/schema";
import { eq, desc, and, count } from "drizzle-orm";
import { authenticate } from "../middleware/auth";
import { aiService } from "../services/aiService";

export async function dlqRoutes(app: FastifyInstance) {
  // GET /api/projects/:projectId/dlq
  app.get("/projects/:projectId/dlq", { preHandler: authenticate }, async (
    request: FastifyRequest<{
      Params: { projectId: string };
      Querystring: { page?: string; limit?: string; reviewed?: string };
    }>,
    reply
  ) => {
    const page = parseInt(request.query.page ?? "1");
    const limit = Math.min(parseInt(request.query.limit ?? "20"), 100);
    const offset = (page - 1) * limit;

    // Join through queues to filter by project
    const entries = await db
      .select({
        dlq: deadLetterQueue,
        jobName: jobs.name,
        payload: jobs.payload,
        queueName: queues.name,
      })
      .from(deadLetterQueue)
      .innerJoin(jobs, eq(deadLetterQueue.jobId, jobs.id))
      .innerJoin(queues, eq(deadLetterQueue.queueId, queues.id))
      .where(eq(queues.projectId, request.params.projectId))
      .orderBy(desc(deadLetterQueue.movedAt))
      .limit(limit)
      .offset(offset);

    const [{ total }] = await db
      .select({ total: count() })
      .from(deadLetterQueue)
      .innerJoin(queues, eq(deadLetterQueue.queueId, queues.id))
      .where(eq(queues.projectId, request.params.projectId));

    const formattedEntries = entries.map((entry) => ({
      id: entry.dlq.id,
      jobId: entry.dlq.job_id,
      job: { name: entry.jobName, payload: (entry as any).payload },
      queue: { name: entry.queueName },
      attemptCount: entry.dlq.attempt_count,
      finalError: entry.dlq.final_error,
      finalStack: entry.dlq.final_stack,
      reason: entry.dlq.reason,
      createdAt: entry.dlq.moved_at,
    }));

    return {
      data: formattedEntries,
      pagination: { page, limit, total: Number(total), pages: Math.ceil(Number(total) / limit) },
    };
  });

  // POST /api/dlq/:id/retry — requeue from DLQ
  app.post("/dlq/:id/retry", { preHandler: authenticate }, async (
    request: FastifyRequest<{ Params: { id: string } }>,
    reply
  ) => {
    const [entry] = await db
      .select()
      .from(deadLetterQueue)
      .where(eq(deadLetterQueue.id, request.params.id))
      .limit(1);

    if (!entry) return reply.code(404).send({ error: "Not Found" });

    // Reset job back to queued
    await Promise.all([
      db.update(jobs).set({
        status: "queued",
        runAt: new Date().toISOString(),
        attemptCount: 0,
        errorMessage: null,
        errorStack: null,
        claimedAt: null,
        startedAt: null,
        completedAt: null,
        failedAt: null,
        workerId: null,
        updatedAt: new Date().toISOString(),
      } as any).where(eq(jobs.id, entry.job_id || entry.jobId)),

      db.update(deadLetterQueue).set({
        requeuedAt: new Date().toISOString(),
        reviewed: true,
      } as any).where(eq(deadLetterQueue.id, request.params.id)),
    ]);

    return { message: "Job requeued successfully" };
  });

  // POST /api/dlq/:id/discard
  app.post("/dlq/:id/discard", { preHandler: authenticate }, async (
    request: FastifyRequest<{ Params: { id: string } }>,
    reply
  ) => {
    await db.update(deadLetterQueue)
      .set({ reviewed: true } as any)
      .where(eq(deadLetterQueue.id, request.params.id));
    return { message: "Marked as discarded" };
  });

  // GET /api/dlq/:id/ai-summary — generate AI failure analysis
  app.get("/dlq/:id/ai-summary", { preHandler: authenticate }, async (
    request: FastifyRequest<{ Params: { id: string } }>,
    reply
  ) => {
    const [entry] = await db
      .select({ dlq: deadLetterQueue, job: jobs })
      .from(deadLetterQueue)
      .innerJoin(jobs, eq(deadLetterQueue.jobId, jobs.id))
      .where(eq(deadLetterQueue.id, request.params.id))
      .limit(1);

    if (!entry) return reply.code(404).send({ error: "Not Found" });

    // Return cached summary if available
    if (entry.dlq.ai_summary || entry.dlq.aiSummary) {
      return { summary: entry.dlq.ai_summary || entry.dlq.aiSummary, cached: true };
    }

    // Generate AI summary
    const summary = await aiService.generateFailureSummary({
      jobName: entry.job.name,
      payload: entry.job.payload as object,
      error: entry.dlq.final_error || entry.dlq.finalError || "Unknown error",
      stack: entry.dlq.final_stack || entry.dlq.finalStack || "",
      attemptCount: entry.dlq.attempt_count || entry.dlq.attemptCount,
    });

    // Cache the summary
    await db.update(deadLetterQueue)
      .set({ aiSummary: summary } as any)
      .where(eq(deadLetterQueue.id, request.params.id));

    return { summary, cached: false };
  });
}
