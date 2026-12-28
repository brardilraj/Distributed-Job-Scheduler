import type { FastifyInstance } from "fastify";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { z } from "zod/v4";
import type { WorkerSummary } from "@job-scheduler/shared";
import { jobs, notify, queues, recoverJobs, workerHeartbeats, workers } from "@job-scheduler/shared/db";
import type { Deps } from "../deps";
import { notFound } from "../errors";
import { requireAccess } from "../middleware/access";
import { requireApiKey } from "../middleware/auth";
import { workerState } from "../services/stats";

const registerBody = z.object({
  hostname: z.string().min(1).max(200),
  pid: z.number().int(),
  concurrency: z.number().int().min(1).max(100).default(5),
  /** Empty means every queue in the project. */
  queues: z.array(z.string().max(100)).max(100).default([]),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

type ProjectParams = { Params: { projectId: string } };
type WorkerParams = { Params: { workerId: string } };

export function workersRoutes({ db, staleTimeoutMs }: Deps) {
  return async (app: FastifyInstance): Promise<void> => {
    // ── Called by workers, with the project API key ──────────────────────────

    app.post("/workers/register", { preHandler: requireApiKey(db) }, async (request, reply) => {
      const body = registerBody.parse(request.body);
      const project = request.apiKeyProject!;
      const [worker] = await db.insert(workers).values({ ...body, projectId: project.id }).returning();
      const projectQueues = await db.select({ name: queues.name }).from(queues).where(eq(queues.projectId, project.id));
      await notify(db, { type: "worker.updated", projectId: project.id, workerId: worker!.id });
      return reply.code(201).send({
        id: worker!.id,
        projectId: project.id,
        projectQueues: projectQueues.map((q) => q.name),
      });
    });

    /** Clean shutdown. Unfinished jobs go back to the queue at once. */
    app.post<WorkerParams>("/workers/:workerId/deregister", { preHandler: requireApiKey(db) }, async (request) => {
      const project = request.apiKeyProject!;
      const id = z.string().uuid().parse(request.params.workerId);
      const [worker] = await db
        .update(workers)
        .set({ status: "offline", currentJobs: 0, stoppedAt: sql`now()` })
        .where(and(eq(workers.id, id), eq(workers.projectId, project.id)))
        .returning({ id: workers.id });
      if (!worker) throw notFound("Worker");
      const released = await recoverJobs(db, eq(jobs.workerId, id), "The worker shut down before this job finished.");
      await notify(db, { type: "worker.updated", projectId: project.id, workerId: id });
      return { requeued: released.requeued.length, dead: released.dead.length };
    });

    // ── Called by the dashboard ──────────────────────────────────────────────

    app.get<ProjectParams>(
      "/projects/:projectId/workers",
      { preHandler: requireAccess(db, "project", "viewer") },
      async (request): Promise<WorkerSummary[]> => {
        const rows = await db
          .select()
          .from(workers)
          .where(
            and(eq(workers.projectId, request.params.projectId), sql`${workers.lastHeartbeat} > now() - interval '7 days'`)
          )
          .orderBy(desc(workers.lastHeartbeat), asc(workers.hostname))
          .limit(200);
        return rows.map((w) => ({ ...w, state: workerState(w, staleTimeoutMs) }));
      }
    );

    app.get<WorkerParams>(
      "/workers/:workerId",
      { preHandler: requireAccess(db, "worker", "viewer") },
      async (request) => {
        const [worker] = await db.select().from(workers).where(eq(workers.id, request.params.workerId));
        if (!worker) throw notFound("Worker");
        const heartbeats = await db
          .select()
          .from(workerHeartbeats)
          .where(eq(workerHeartbeats.workerId, worker.id))
          .orderBy(desc(workerHeartbeats.recordedAt))
          .limit(60);
        return { ...worker, state: workerState(worker, staleTimeoutMs), heartbeats };
      }
    );
  };
}
