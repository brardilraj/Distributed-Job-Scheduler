import type { FastifyInstance } from "fastify";
import { and, count, desc, eq } from "drizzle-orm";
import { z } from "zod/v4";
import type { AgentStatus, DlqDetail, DlqListItem, Paginated } from "@job-scheduler/shared";
import { deadLetterQueue, jobs, notify, queues } from "@job-scheduler/shared/db";
import type { Deps } from "../deps";
import { notFound } from "../errors";
import { requireAccess } from "../middleware/access";
import { authenticate } from "../middleware/auth";
import { requeueJob } from "../services/jobs";
import { dlqListColumns } from "../services/stats";
import { pageQuery, pagination } from "./query";

const listQuery = pageQuery.extend({
  state: z.enum(["open", "reviewed", "all"]).default("open"),
  queueId: z.string().uuid().optional(),
});

type ProjectParams = { Params: { projectId: string } };
type DlqParams = { Params: { dlqId: string } };

export function dlqRoutes({ db, diagnosis }: Deps) {
  return async (app: FastifyInstance): Promise<void> => {
    app.get<ProjectParams>(
      "/projects/:projectId/dlq",
      { preHandler: requireAccess(db, "project", "viewer") },
      async (request): Promise<Paginated<DlqListItem>> => {
        const { page, limit, state, queueId } = listQuery.parse(request.query);
        const where = and(
          eq(queues.projectId, request.params.projectId),
          state === "all" ? undefined : eq(deadLetterQueue.reviewed, state === "reviewed"),
          queueId ? eq(deadLetterQueue.queueId, queueId) : undefined
        );
        const [rows, [total]] = await Promise.all([
          db
            .select(dlqListColumns)
            .from(deadLetterQueue)
            .innerJoin(jobs, eq(deadLetterQueue.jobId, jobs.id))
            .innerJoin(queues, eq(deadLetterQueue.queueId, queues.id))
            .where(where)
            .orderBy(desc(deadLetterQueue.movedAt), desc(deadLetterQueue.id))
            .limit(limit)
            .offset((page - 1) * limit),
          db
            .select({ n: count() })
            .from(deadLetterQueue)
            .innerJoin(queues, eq(deadLetterQueue.queueId, queues.id))
            .where(where),
        ]);
        return { data: rows, pagination: pagination(page, limit, total?.n ?? 0) };
      }
    );

    app.get<DlqParams>(
      "/dlq/:dlqId",
      { preHandler: requireAccess(db, "dlq", "viewer") },
      async (request): Promise<DlqDetail> => {
        const [entry] = await db
          .select({
            ...dlqListColumns,
            finalStack: deadLetterQueue.finalStack,
            payload: jobs.payload,
            jobStatus: jobs.status,
          })
          .from(deadLetterQueue)
          .innerJoin(jobs, eq(deadLetterQueue.jobId, jobs.id))
          .innerJoin(queues, eq(deadLetterQueue.queueId, queues.id))
          .where(eq(deadLetterQueue.id, request.params.dlqId));
        if (!entry) throw notFound("Dead letter entry");
        return entry;
      }
    );

    /** Replays the job: back to the queue with a full set of attempts. */
    app.post<DlqParams>(
      "/dlq/:dlqId/retry",
      { preHandler: requireAccess(db, "dlq", "member") },
      async (request) => {
        const [entry] = await db
          .select({ jobId: deadLetterQueue.jobId })
          .from(deadLetterQueue)
          .where(eq(deadLetterQueue.id, request.params.dlqId));
        if (!entry) throw notFound("Dead letter entry");
        return requeueJob(db, request.access.projectId, entry.jobId);
      }
    );

    /** Marks the entry as reviewed. The job stays dead and nothing is deleted. */
    app.post<DlqParams>(
      "/dlq/:dlqId/discard",
      { preHandler: requireAccess(db, "dlq", "member") },
      async (request) => {
        const { dlqId } = request.params;
        await db.update(deadLetterQueue).set({ reviewed: true }).where(eq(deadLetterQueue.id, dlqId));
        await notify(db, { type: "dlq.updated", projectId: request.access.projectId, dlqId });
        return { reviewed: true };
      }
    );

    // ── Failure diagnosis ────────────────────────────────────────────────────

    app.get("/agent/status", { preHandler: authenticate }, async (): Promise<AgentStatus> => diagnosis.status());

    /** Starts a run and returns at once. Progress arrives as `diagnosis.updated` events. */
    app.post<DlqParams>(
      "/dlq/:dlqId/diagnose",
      {
        preHandler: requireAccess(db, "dlq", "member"),
        config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
      },
      async (request, reply) => {
        const run = await diagnosis.start(request.access.projectId, request.params.dlqId, request.user.id);
        return reply.code(202).send(run);
      }
    );

    app.get<DlqParams>(
      "/dlq/:dlqId/diagnoses",
      { preHandler: requireAccess(db, "dlq", "viewer") },
      async (request) => diagnosis.list(request.params.dlqId)
    );

    app.get<{ Params: { runId: string } }>(
      "/diagnoses/:runId",
      { preHandler: requireAccess(db, "run", "viewer") },
      async (request) => diagnosis.get(request.params.runId)
    );

    /** Pattern matching without a model. Computed on request and never stored. */
    app.get<DlqParams>(
      "/dlq/:dlqId/rule-check",
      { preHandler: requireAccess(db, "dlq", "viewer") },
      async (request) => diagnosis.ruleCheck(request.access.projectId, request.params.dlqId)
    );
  };
}
