import type { FastifyInstance } from "fastify";
import { and, asc, eq, sql } from "drizzle-orm";
import { z } from "zod/v4";
import type { QueueSummary } from "@job-scheduler/shared";
import { notify, queues, retryPolicies, type Db } from "@job-scheduler/shared/db";
import type { Deps } from "../deps";
import { badRequest, notFound } from "../errors";
import { requireAccess } from "../middleware/access";
import { countJobsByQueue, countsFor } from "../services/stats";
import { windowQuery } from "./query";

const queueFields = z.object({
  name: z.string().min(1).max(100).regex(/^[a-z0-9_-]+$/, "use lower case letters, digits, hyphens and underscores"),
  description: z.string().max(500).nullable().optional(),
  priority: z.number().int().min(1).max(10).optional(),
  concurrencyLimit: z.number().int().min(1).max(1000).optional(),
  retryPolicyId: z.string().uuid().nullable().optional(),
  deadLetterQueueEnabled: z.boolean().optional(),
});

const retryPolicyBody = z
  .object({
    name: z.string().min(1).max(100),
    strategy: z.enum(["fixed", "linear", "exponential"]),
    maxAttempts: z.number().int().min(1).max(20).default(3),
    initialDelayMs: z.number().int().min(100).max(3_600_000).default(1000),
    maxDelayMs: z.number().int().min(100).max(3_600_000).default(60_000),
    multiplier: z.number().min(1).max(10).default(2),
    jitter: z.boolean().default(true),
  })
  .refine((p) => p.maxDelayMs >= p.initialDelayMs, { message: "must be at least initialDelayMs", path: ["maxDelayMs"] });

type ProjectParams = { Params: { projectId: string } };
type QueueParams = { Params: { queueId: string } };

async function checkPolicy(db: Db, projectId: string, policyId: string | null | undefined): Promise<void> {
  if (!policyId) return;
  const [policy] = await db
    .select({ id: retryPolicies.id })
    .from(retryPolicies)
    .where(and(eq(retryPolicies.id, policyId), eq(retryPolicies.projectId, projectId)));
  if (!policy) throw badRequest("retryPolicyId is not a policy of this project");
}

export function queuesRoutes({ db }: Deps) {
  return async (app: FastifyInstance): Promise<void> => {
    const list = async (projectId: string, queueId?: string): Promise<QueueSummary[]> => {
      const [rows, counts] = await Promise.all([
        db
          .select({ queue: queues, retryPolicy: retryPolicies })
          .from(queues)
          .leftJoin(retryPolicies, eq(queues.retryPolicyId, retryPolicies.id))
          .where(and(eq(queues.projectId, projectId), queueId ? eq(queues.id, queueId) : undefined))
          .orderBy(asc(queues.priority), asc(queues.name)),
        countJobsByQueue(db, projectId),
      ]);
      return rows.map((r) => ({ ...r.queue, retryPolicy: r.retryPolicy, stats: countsFor(counts, r.queue.id) }));
    };

    app.get<ProjectParams>(
      "/projects/:projectId/queues",
      { preHandler: requireAccess(db, "project", "viewer") },
      async (request) => list(request.params.projectId)
    );

    app.post<ProjectParams>(
      "/projects/:projectId/queues",
      { preHandler: requireAccess(db, "project", "admin") },
      async (request, reply) => {
        const body = queueFields.parse(request.body);
        const { projectId } = request.params;
        await checkPolicy(db, projectId, body.retryPolicyId);
        const [queue] = await db.insert(queues).values({ ...body, projectId }).returning();
        await notify(db, { type: "queue.updated", projectId, queueId: queue!.id });
        return reply.code(201).send(queue);
      }
    );

    app.get<QueueParams>(
      "/queues/:queueId",
      { preHandler: requireAccess(db, "queue", "viewer") },
      async (request) => {
        const [queue] = await list(request.access.projectId, request.params.queueId);
        if (!queue) throw notFound("Queue");
        return queue;
      }
    );

    app.put<QueueParams>(
      "/queues/:queueId",
      { preHandler: requireAccess(db, "queue", "admin") },
      async (request) => {
        const body = queueFields.partial().parse(request.body);
        const { projectId } = request.access;
        await checkPolicy(db, projectId, body.retryPolicyId);
        const [queue] = await db
          .update(queues)
          .set({ ...body, updatedAt: new Date() })
          .where(eq(queues.id, request.params.queueId))
          .returning();
        if (!queue) throw notFound("Queue");
        await notify(db, { type: "queue.updated", projectId, queueId: queue.id });
        return queue;
      }
    );

    /** Deletes the queue and everything in it. */
    app.delete<QueueParams>(
      "/queues/:queueId",
      { preHandler: requireAccess(db, "queue", "admin") },
      async (request, reply) => {
        const { queueId } = request.params;
        await db.transaction(async (tx) => {
          // Logs point at executions without a cascade, so they have to go first.
          await tx.execute(sql`DELETE FROM job_logs USING jobs WHERE job_logs.job_id = jobs.id AND jobs.queue_id = ${queueId}`);
          await tx.delete(queues).where(eq(queues.id, queueId));
          await notify(tx, { type: "queue.updated", projectId: request.access.projectId, queueId });
        });
        return reply.code(204).send();
      }
    );

    for (const [action, paused] of [["pause", true], ["resume", false]] as const) {
      app.post<QueueParams>(
        `/queues/:queueId/${action}`,
        { preHandler: requireAccess(db, "queue", "member") },
        async (request) => {
          const { queueId } = request.params;
          await db.update(queues).set({ paused, updatedAt: new Date() }).where(eq(queues.id, queueId));
          await notify(db, { type: "queue.updated", projectId: request.access.projectId, queueId });
          return { paused };
        }
      );
    }

    app.get<QueueParams>(
      "/queues/:queueId/stats",
      { preHandler: requireAccess(db, "queue", "viewer") },
      async (request) => {
        const { window } = windowQuery.parse(request.query);
        const since = sql`now() - make_interval(hours => ${window})`;
        const [row] = await db.execute<Record<string, number | null>>(sql`
          SELECT count(*) FILTER (WHERE status = 'completed' AND completed_at > ${since})::int AS completed,
                 count(*) FILTER (WHERE status IN ('failed', 'dead') AND failed_at > ${since})::int AS failed,
                 count(*) FILTER (WHERE status = 'queued')::int AS waiting,
                 count(*) FILTER (WHERE status IN ('claimed', 'running'))::int AS active,
                 (avg(elapsed_ms) FILTER (WHERE status = 'completed' AND completed_at > ${since}))::float AS "avgMs",
                 (percentile_cont(0.5) WITHIN GROUP (ORDER BY elapsed_ms)
                   FILTER (WHERE status = 'completed' AND completed_at > ${since}))::float AS "p50Ms",
                 (percentile_cont(0.95) WITHIN GROUP (ORDER BY elapsed_ms)
                   FILTER (WHERE status = 'completed' AND completed_at > ${since}))::float AS "p95Ms"
          FROM jobs WHERE queue_id = ${request.params.queueId}
        `);
        return { windowHours: window, ...row };
      }
    );

    app.get<ProjectParams>(
      "/projects/:projectId/retry-policies",
      { preHandler: requireAccess(db, "project", "viewer") },
      async (request) =>
        db
          .select()
          .from(retryPolicies)
          .where(eq(retryPolicies.projectId, request.params.projectId))
          .orderBy(asc(retryPolicies.name))
    );

    app.post<ProjectParams>(
      "/projects/:projectId/retry-policies",
      { preHandler: requireAccess(db, "project", "admin") },
      async (request, reply) => {
        const body = retryPolicyBody.parse(request.body);
        const [policy] = await db
          .insert(retryPolicies)
          .values({ ...body, projectId: request.params.projectId })
          .returning();
        return reply.code(201).send(policy);
      }
    );
  };
}
