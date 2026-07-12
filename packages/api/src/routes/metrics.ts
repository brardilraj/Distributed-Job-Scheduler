// @ts-nocheck
import { FastifyInstance, FastifyRequest } from "fastify";
import { db } from "../db";
import { jobs, queues, workers, deadLetterQueue } from "../db/schema";
import { eq, sql, count, and, gte } from "drizzle-orm";
import { authenticate } from "../middleware/auth";

export async function metricsRoutes(app: FastifyInstance) {
  // GET /api/projects/:projectId/metrics
  app.get("/projects/:projectId/metrics", { preHandler: authenticate }, async (
    request: FastifyRequest<{ Params: { projectId: string }; Querystring: { window?: string } }>,
    reply
  ) => {
    const { projectId } = request.params;
    const windowHours = parseInt(request.query.window ?? "24");
    const sinceDate = new Date(Date.now() - windowHours * 3600000);
    const since = sinceDate.toISOString();

    const [jobStats] = await db.execute(sql`
      SELECT
        count(*) as total_jobs,
        count(*) filter (where j.status = 'queued') as queued,
        count(*) filter (where j.status = 'running') as running,
        count(*) filter (where j.status = 'completed') as completed,
        count(*) filter (where j.status = 'failed') as failed,
        count(*) filter (where j.status = 'dead') as dead,
        count(*) filter (where j.status = 'scheduled') as scheduled,
        count(*) filter (where j.status = 'completed' and j.completed_at > ${since}) as completed_window,
        count(*) filter (where j.status = 'failed' and j.failed_at > ${since}) as failed_window,
        avg(j.elapsed_ms) filter (where j.status = 'completed' and j.elapsed_ms is not null) as avg_duration_ms,
        percentile_cont(0.5) within group (order by j.elapsed_ms) filter (where j.status = 'completed') as p50_ms,
        percentile_cont(0.95) within group (order by j.elapsed_ms) filter (where j.status = 'completed') as p95_ms,
        percentile_cont(0.99) within group (order by j.elapsed_ms) filter (where j.status = 'completed') as p99_ms
      FROM jobs j
      INNER JOIN queues q ON j.queue_id = q.id
      WHERE q.project_id = ${projectId}
    `);

    const [workerStats] = await db.execute(sql`
      SELECT
        count(*) as total_workers,
        count(*) filter (where status != 'offline' and last_heartbeat > now() - interval '30 seconds') as active_workers,
        count(*) filter (where status = 'offline') as offline_workers,
        sum(current_jobs) as total_running_jobs
      FROM workers
      WHERE project_id = ${projectId}
    `);

    const [dlqStats] = await db.execute(sql`
      SELECT
        count(*) as total_dlq,
        count(*) filter (where reviewed = false) as unreviewed_dlq
      FROM dead_letter_queue dlq
      INNER JOIN queues q ON dlq.queue_id = q.id
      WHERE q.project_id = ${projectId}
    `);

    // Throughput over time (hourly buckets for the window)
    const throughput = await db.execute(sql`
      SELECT
        date_trunc('hour', completed_at) as hour,
        count(*) as completed,
        count(*) filter (where status = 'failed') as failed
      FROM jobs j
      INNER JOIN queues q ON j.queue_id = q.id
      WHERE q.project_id = ${projectId}
        AND j.created_at > ${since}
      GROUP BY 1
      ORDER BY 1 ASC
    `);

    return {
      jobs: jobStats,
      workers: workerStats,
      dlq: dlqStats,
      throughput,
      windowHours,
    };
  });

  // GET /api/projects/:projectId/health
  app.get("/projects/:projectId/health", { preHandler: authenticate }, async (
    request: FastifyRequest<{ Params: { projectId: string } }>,
    reply
  ) => {
    const { projectId } = request.params;

    const [activeWorkers] = await db.execute(sql`
      SELECT count(*) as count 
      FROM workers 
      WHERE project_id = ${projectId} 
        AND status != 'offline' 
        AND last_heartbeat > now() - interval '30 seconds'
    `);

    const [stuckJobs] = await db.execute(sql`
      SELECT count(*) as count
      FROM jobs j
      INNER JOIN queues q ON j.queue_id = q.id
      WHERE q.project_id = ${projectId}
        AND j.status IN ('running', 'claimed')
        AND j.started_at < now() - interval '5 minutes'
    `);

    const workerCount = Number((activeWorkers as any).count ?? 0);
    const stuckCount = Number((stuckJobs as any).count ?? 0);

    let health: "healthy" | "degraded" | "critical" = "healthy";
    if (workerCount === 0) health = "critical";
    else if (stuckCount > 10) health = "degraded";

    return { health, activeWorkers: workerCount, stuckJobs: stuckCount };
  });
}
