import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { and, asc, count, desc, eq, ilike, inArray, sql } from "drizzle-orm";
import { z } from "zod/v4";
import { JOB_STATUSES, JOB_TRANSITIONS, type JobDetail, type JobListItem, type Paginated } from "@job-scheduler/shared";
import { batchJobs, deadLetterQueue, jobExecutions, jobLogs, jobs, notify, queues } from "@job-scheduler/shared/db";
import type { Deps } from "../deps";
import { notFound } from "../errors";
import { requireAccess } from "../middleware/access";
import { cancelJob, createJob, defaultMaxAttempts, requeueJob, toNewJob } from "../services/jobs";
import { jobListColumns } from "../services/stats";
import { pageQuery, pagination } from "./query";

const jobBody = z.object({
  name: z.string().min(1).max(200),
  payload: z.record(z.string(), z.unknown()).default({}),
  priority: z.number().int().min(1).max(10).default(5),
  maxAttempts: z.number().int().min(1).max(20).optional(),
  runAt: z.string().datetime({ offset: true }).optional(),
  idempotencyKey: z.string().min(1).max(200).optional(),
  tags: z.array(z.string().max(100)).max(20).optional(),
  dependsOn: z.array(z.string().uuid()).max(100).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});
const delayedJobBody = jobBody.omit({ runAt: true }).extend({ delayMs: z.number().int().min(1).max(31_536_000_000) });
const batchBody = z.object({
  name: z.string().min(1).max(200),
  jobs: z.array(jobBody.omit({ dependsOn: true })).min(1).max(1000),
});

const statusList = z
  .string()
  .transform((s) => s.split(","))
  .pipe(z.array(z.enum(JOB_STATUSES)));
const listQuery = pageQuery.extend({
  status: statusList.optional(),
  queueId: z.string().uuid().optional(),
  name: z.string().max(200).optional(),
  sortBy: z.enum(["createdAt", "runAt", "priority"]).default("createdAt"),
  sortDir: z.enum(["asc", "desc"]).default("desc"),
});

const logQuery = z.object({
  level: z.enum(["debug", "info", "warn", "error"]).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(500),
});

type ProjectParams = { Params: { projectId: string } };
type QueueParams = { Params: { queueId: string } };
type JobParams = { Params: { jobId: string } };

export function jobsRoutes({ db }: Deps) {
  return async (app: FastifyInstance): Promise<void> => {
    const list = async (projectId: string, rawQuery: unknown, onlyQueue?: string): Promise<Paginated<JobListItem>> => {
      const query = listQuery.parse(rawQuery);
      const queueId = onlyQueue ?? query.queueId;
      const where = and(
        eq(queues.projectId, projectId),
        queueId ? eq(jobs.queueId, queueId) : undefined,
        query.status ? inArray(jobs.status, query.status) : undefined,
        // Escaped, so that a search for "50%" does not act as a wildcard.
        query.name ? ilike(jobs.name, `%${query.name.replace(/[\\%_]/g, "\\$&")}%`) : undefined
      );
      const direction = query.sortDir === "asc" ? asc : desc;
      const [rows, [total]] = await Promise.all([
        db
          .select(jobListColumns)
          .from(jobs)
          .innerJoin(queues, eq(jobs.queueId, queues.id))
          .where(where)
          .orderBy(direction(jobs[query.sortBy]), desc(jobs.id))
          .limit(query.limit)
          .offset((query.page - 1) * query.limit),
        db.select({ n: count() }).from(jobs).innerJoin(queues, eq(jobs.queueId, queues.id)).where(where),
      ]);
      return { data: rows, pagination: pagination(query.page, query.limit, total?.n ?? 0) };
    };

    app.get<ProjectParams>(
      "/projects/:projectId/jobs",
      { preHandler: requireAccess(db, "project", "viewer") },
      async (request) => list(request.params.projectId, request.query)
    );

    app.get<QueueParams>(
      "/queues/:queueId/jobs",
      { preHandler: requireAccess(db, "queue", "viewer") },
      async (request) => list(request.access.projectId, request.query, request.params.queueId)
    );

    /** 201 for a new job. 200 with the existing job when the idempotency key was used before. */
    app.post<QueueParams>(
      "/queues/:queueId/jobs",
      { preHandler: requireAccess(db, "queue", "member") },
      async (request, reply) => {
        const body = jobBody.parse(request.body);
        const { job, created } = await createJob(db, request.access.projectId, request.params.queueId, body);
        return reply.code(created ? 201 : 200).send(job);
      }
    );

    app.post<QueueParams>(
      "/queues/:queueId/jobs/delayed",
      { preHandler: requireAccess(db, "queue", "member") },
      async (request, reply) => {
        const body = delayedJobBody.parse(request.body);
        const { job, created } = await createJob(db, request.access.projectId, request.params.queueId, body);
        return reply.code(created ? 201 : 200).send(job);
      }
    );

    app.post<QueueParams>(
      "/queues/:queueId/jobs/batch",
      { preHandler: requireAccess(db, "queue", "member") },
      async (request, reply) => {
        const body = batchBody.parse(request.body);
        const { queueId } = request.params;
        const { projectId } = request.access;
        const batchId = randomUUID();
        const now = new Date();
        await db.transaction(async (tx) => {
          const maxAttempts = await defaultMaxAttempts(tx, queueId);
          await tx.insert(batchJobs).values({ id: batchId, queueId, name: body.name, totalJobs: body.jobs.length });
          await tx.insert(jobs).values(
            body.jobs.map((input) => {
              const runAt = input.runAt ? new Date(input.runAt) : now;
              return { ...toNewJob(queueId, input, maxAttempts, runAt > now ? "scheduled" : "queued", runAt), batchId };
            })
          );
          await notify(tx, { type: "batch.created", projectId, queueId, batchId });
        });
        return reply.code(201).send({ batchId, totalJobs: body.jobs.length });
      }
    );

    app.get<{ Params: { batchId: string } }>(
      "/batches/:batchId",
      { preHandler: requireAccess(db, "batch", "viewer") },
      async (request) => {
        const [batch] = await db.select().from(batchJobs).where(eq(batchJobs.id, request.params.batchId));
        if (!batch) throw notFound("Batch");
        return batch;
      }
    );

    app.get<JobParams>(
      "/jobs/:jobId",
      { preHandler: requireAccess(db, "job", "viewer") },
      async (request): Promise<JobDetail> => {
        const [row] = await db
          .select({
            job: jobs,
            queueName: queues.name,
            dlqId: sql<string | null>`(
              SELECT d.id FROM ${deadLetterQueue} d WHERE d.job_id = ${jobs.id} ORDER BY d.moved_at DESC LIMIT 1
            )`,
          })
          .from(jobs)
          .innerJoin(queues, eq(jobs.queueId, queues.id))
          .where(eq(jobs.id, request.params.jobId));
        if (!row) throw notFound("Job");
        return {
          ...row.job,
          queueName: row.queueName,
          dlqId: row.dlqId,
          allowedTransitions: [...JOB_TRANSITIONS[row.job.status]],
        };
      }
    );

    /** Cancels the job. The row stays, with status `cancelled`. */
    app.delete<JobParams>(
      "/jobs/:jobId",
      { preHandler: requireAccess(db, "job", "member") },
      async (request, reply) => {
        await cancelJob(db, request.access.projectId, request.params.jobId);
        return reply.code(204).send();
      }
    );

    app.post<JobParams>(
      "/jobs/:jobId/retry",
      { preHandler: requireAccess(db, "job", "member") },
      async (request) => requeueJob(db, request.access.projectId, request.params.jobId)
    );

    app.get<JobParams>(
      "/jobs/:jobId/logs",
      { preHandler: requireAccess(db, "job", "viewer") },
      async (request) => {
        const { level, limit } = logQuery.parse(request.query);
        return db
          .select()
          .from(jobLogs)
          .where(and(eq(jobLogs.jobId, request.params.jobId), level ? eq(jobLogs.level, level) : undefined))
          .orderBy(asc(jobLogs.loggedAt), asc(jobLogs.id))
          .limit(limit);
      }
    );

    app.get<JobParams>(
      "/jobs/:jobId/executions",
      { preHandler: requireAccess(db, "job", "viewer") },
      async (request) =>
        db
          .select()
          .from(jobExecutions)
          .where(eq(jobExecutions.jobId, request.params.jobId))
          // A retried job starts again from attempt 1, so order by time.
          .orderBy(asc(jobExecutions.startedAt), asc(jobExecutions.id))
    );
  };
}
