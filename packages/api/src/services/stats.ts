import { and, desc, eq, gt, sql } from "drizzle-orm";
import {
  errorSignature,
  JOB_STATUSES,
  type DlqListItem,
  type JobCounts,
  type JobListItem,
  type Metrics,
  type Overview,
  type StuckJob,
  type ThroughputPoint,
  type WorkerState,
} from "@job-scheduler/shared";
import { deadLetterQueue, diagnosisRuns, jobs, queues, workers, type Db, type Worker } from "@job-scheduler/shared/db";

/** A queue is failing when at least this share of its finished jobs failed. */
const FAILING_SHARE = 0.2;
/** Only this many of the newest dead letters are grouped, so the overview stays cheap. */
const GROUPED_DEAD_LETTERS = 200;
const MAX_GROUPS = 5;
/** Active or waiting for longer than this counts as stuck. */
const STUCK_MINUTES = 5;

const emptyCounts = (): JobCounts => ({
  ...(Object.fromEntries(JOB_STATUSES.map((s) => [s, 0])) as Omit<JobCounts, "total">),
  total: 0,
});

/** Job counts by status for each queue. Queues without jobs are missing from the map. */
export async function countJobsByQueue(db: Db, projectId: string): Promise<Map<string, JobCounts>> {
  const rows = await db
    .select({ queueId: jobs.queueId, status: jobs.status, n: sql<number>`count(*)::int` })
    .from(jobs)
    .innerJoin(queues, eq(jobs.queueId, queues.id))
    .where(eq(queues.projectId, projectId))
    .groupBy(jobs.queueId, jobs.status);
  const result = new Map<string, JobCounts>();
  for (const row of rows) {
    const counts = result.get(row.queueId) ?? emptyCounts();
    counts[row.status] += row.n;
    counts.total += row.n;
    result.set(row.queueId, counts);
  }
  return result;
}

export const countsFor = (map: Map<string, JobCounts>, queueId: string): JobCounts => map.get(queueId) ?? emptyCounts();

function sumCounts(map: Map<string, JobCounts>): JobCounts {
  const total = emptyCounts();
  for (const counts of map.values()) {
    for (const key of Object.keys(total) as (keyof JobCounts)[]) total[key] += counts[key];
  }
  return total;
}

export function workerState(worker: Pick<Worker, "stoppedAt" | "lastHeartbeat">, staleTimeoutMs: number): WorkerState {
  if (worker.stoppedAt) return "stopped";
  const age = Date.now() - (worker.lastHeartbeat?.getTime() ?? 0);
  return age > staleTimeoutMs ? "lost" : "online";
}

/** One row per queue: jobs that finished inside the window. `failed` includes dead jobs. */
async function finishedByQueue(db: Db, projectId: string, windowHours: number) {
  return db.execute<{
    id: string;
    name: string;
    completed: number;
    failed: number;
    p95_ms: number | null;
    last_error: string | null;
  }>(sql`
    SELECT q.id, q.name,
           count(*) FILTER (WHERE j.status = 'completed')::int AS completed,
           count(*) FILTER (WHERE j.status IN ('failed', 'dead'))::int AS failed,
           (percentile_cont(0.95) WITHIN GROUP (ORDER BY j.elapsed_ms) FILTER (WHERE j.status = 'completed'))::float AS p95_ms,
           (array_agg(j.error_message ORDER BY j.failed_at DESC) FILTER (WHERE j.status IN ('failed', 'dead')))[1] AS last_error
    FROM queues q
    JOIN jobs j ON j.queue_id = q.id
    WHERE q.project_id = ${projectId}
      AND ((j.status = 'completed' AND j.completed_at > now() - make_interval(hours => ${windowHours}))
        OR (j.status IN ('failed', 'dead') AND j.failed_at > now() - make_interval(hours => ${windowHours})))
    GROUP BY q.id, q.name
    ORDER BY failed DESC, q.name
  `);
}

async function durations(db: Db, projectId: string, windowHours: number) {
  const [row] = await db.execute<Record<"avg" | "p50" | "p95" | "p99", number | null>>(sql`
    SELECT avg(j.elapsed_ms)::float AS avg,
           (percentile_cont(0.5)  WITHIN GROUP (ORDER BY j.elapsed_ms))::float AS p50,
           (percentile_cont(0.95) WITHIN GROUP (ORDER BY j.elapsed_ms))::float AS p95,
           (percentile_cont(0.99) WITHIN GROUP (ORDER BY j.elapsed_ms))::float AS p99
    FROM jobs j JOIN queues q ON q.id = j.queue_id
    WHERE q.project_id = ${projectId} AND j.status = 'completed'
      AND j.completed_at > now() - make_interval(hours => ${windowHours})
  `);
  return row ?? { avg: null, p50: null, p95: null, p99: null };
}

/** Every hour in the window, including the empty ones, so the chart has no gaps. */
async function throughput(db: Db, projectId: string, windowHours: number): Promise<ThroughputPoint[]> {
  const rows = await db.execute<{ hour: string; completed: number; failed: number }>(sql`
    WITH finished AS (
      SELECT date_trunc('hour', CASE WHEN j.status = 'completed' THEN j.completed_at ELSE j.failed_at END) AS hour,
             j.status
      FROM jobs j JOIN queues q ON q.id = j.queue_id
      WHERE q.project_id = ${projectId} AND j.status IN ('completed', 'failed', 'dead')
    )
    SELECT h.hour,
           count(*) FILTER (WHERE f.status = 'completed')::int AS completed,
           count(*) FILTER (WHERE f.status IN ('failed', 'dead'))::int AS failed
    FROM generate_series(
           date_trunc('hour', now()) - make_interval(hours => ${windowHours - 1}),
           date_trunc('hour', now()), interval '1 hour') AS h(hour)
    LEFT JOIN finished f ON f.hour = h.hour
    GROUP BY h.hour ORDER BY h.hour
  `);
  return rows.map((r) => ({ hour: new Date(r.hour), completed: r.completed, failed: r.failed }));
}

/** Jobs that will not finish without someone looking at them. */
async function stuckJobs(db: Db, projectId: string, staleTimeoutMs: number): Promise<StuckJob[]> {
  const rows = await db.execute<{
    id: string;
    name: string;
    queue_name: string;
    status: StuckJob["status"];
    since: string;
    reason: StuckJob["reason"];
  }>(sql`
    SELECT * FROM (
      SELECT j.id, j.name, q.name AS queue_name, j.status,
             CASE WHEN j.status = 'queued' THEN j.run_at ELSE coalesce(j.started_at, j.claimed_at) END AS since,
             CASE
               WHEN j.status IN ('claimed', 'running') AND (w.id IS NULL OR w.stopped_at IS NOT NULL
                 OR w.last_heartbeat < now() - make_interval(secs => ${staleTimeoutMs / 1000})) THEN 'worker_lost'
               WHEN j.status IN ('claimed', 'running')
                 AND coalesce(j.started_at, j.claimed_at) < now() - make_interval(mins => ${STUCK_MINUTES}) THEN 'running_long'
               WHEN j.status = 'queued' AND NOT q.paused
                 AND j.run_at < now() - make_interval(mins => ${STUCK_MINUTES}) THEN 'waiting_long'
             END AS reason
      FROM jobs j
      JOIN queues q ON q.id = j.queue_id
      LEFT JOIN workers w ON w.id = j.worker_id
      WHERE q.project_id = ${projectId} AND j.status IN ('queued', 'claimed', 'running')
    ) AS candidates
    WHERE reason IS NOT NULL
    ORDER BY since LIMIT 20
  `);
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    queueName: r.queue_name,
    status: r.status,
    since: new Date(r.since),
    reason: r.reason,
  }));
}

/**
 * Workers that went silent in the last day without shutting down. A worker is
 * left out once another one with the same name has registered after it, because
 * then somebody has already restarted it.
 */
async function lostWorkers(db: Db, projectId: string, staleTimeoutMs: number) {
  const rows = await db.execute<{ id: string; hostname: string; last_heartbeat: string; held_jobs: number }>(sql`
    SELECT w.id, w.hostname, w.last_heartbeat,
           (SELECT count(*)::int FROM jobs j WHERE j.worker_id = w.id AND j.status IN ('claimed', 'running')) AS held_jobs
    FROM workers w
    WHERE w.project_id = ${projectId}
      AND w.stopped_at IS NULL
      AND w.last_heartbeat < now() - make_interval(secs => ${staleTimeoutMs / 1000})
      AND w.last_heartbeat > now() - interval '24 hours'
      AND NOT EXISTS (
        SELECT 1 FROM workers r
        WHERE r.id <> w.id AND r.project_id = w.project_id AND r.hostname = w.hostname
          AND r.registered_at > w.last_heartbeat
      )
    ORDER BY w.last_heartbeat DESC LIMIT 20
  `);
  return rows.map((r) => ({
    id: r.id,
    hostname: r.hostname,
    lastHeartbeat: new Date(r.last_heartbeat),
    heldJobs: r.held_jobs,
  }));
}

export const jobListColumns = {
  id: jobs.id,
  queueId: jobs.queueId,
  queueName: queues.name,
  name: jobs.name,
  status: jobs.status,
  priority: jobs.priority,
  attemptCount: jobs.attemptCount,
  maxAttempts: jobs.maxAttempts,
  runAt: jobs.runAt,
  createdAt: jobs.createdAt,
  startedAt: jobs.startedAt,
  completedAt: jobs.completedAt,
  failedAt: jobs.failedAt,
  elapsedMs: jobs.elapsedMs,
  errorMessage: jobs.errorMessage,
};

export const dlqListColumns = {
  id: deadLetterQueue.id,
  jobId: deadLetterQueue.jobId,
  jobName: jobs.name,
  queueId: deadLetterQueue.queueId,
  queueName: queues.name,
  attemptCount: deadLetterQueue.attemptCount,
  finalError: deadLetterQueue.finalError,
  reason: deadLetterQueue.reason,
  reviewed: deadLetterQueue.reviewed,
  requeuedAt: deadLetterQueue.requeuedAt,
  movedAt: deadLetterQueue.movedAt,
  diagnosedCategory: sql<DlqListItem["diagnosedCategory"]>`(
    SELECT r.output->>'category' FROM ${diagnosisRuns} r
    WHERE r.dlq_id = ${deadLetterQueue.id} AND r.status = 'succeeded'
    ORDER BY r.created_at DESC LIMIT 1
  )`,
};

type DeadLetterGroup = Overview["attention"]["deadLetters"]["groups"][number];

/** Expects the newest first. */
function groupDeadLetters(
  entries: { id: string; jobName: string; queueName: string; finalError: string | null; movedAt: Date | null }[]
): DeadLetterGroup[] {
  const groups = new Map<string, DeadLetterGroup>();
  for (const { id, movedAt, ...entry } of entries) {
    const key = `${entry.queueName} ${entry.jobName} ${errorSignature(entry.finalError)}`;
    const group = groups.get(key);
    if (group) group.count++;
    else groups.set(key, { ...entry, newestId: id, lastAt: movedAt, count: 1 });
  }
  return [...groups.values()].slice(0, MAX_GROUPS);
}

export async function getOverview(
  db: Db,
  projectId: string,
  windowHours: number,
  staleTimeoutMs: number
): Promise<Overview> {
  const inProject = eq(queues.projectId, projectId);
  const [byQueue, finished, times, series, stuck, lost, projectWorkers, dlqCounts, newestDlq, recent, projectQueues] =
    await Promise.all([
      countJobsByQueue(db, projectId),
      finishedByQueue(db, projectId, windowHours),
      durations(db, projectId, windowHours),
      throughput(db, projectId, windowHours),
      stuckJobs(db, projectId, staleTimeoutMs),
      lostWorkers(db, projectId, staleTimeoutMs),
      db.select().from(workers).where(and(eq(workers.projectId, projectId), gt(workers.lastHeartbeat, sql`now() - interval '1 hour'`))),
      db
        .select({
          unreviewed: sql<number>`count(*) FILTER (WHERE NOT ${deadLetterQueue.reviewed})::int`,
          inWindow: sql<number>`count(*) FILTER (WHERE ${deadLetterQueue.movedAt} > now() - make_interval(hours => ${windowHours}))::int`,
        })
        .from(deadLetterQueue)
        .innerJoin(queues, eq(deadLetterQueue.queueId, queues.id))
        .where(inProject),
      db
        .select({ id: deadLetterQueue.id, jobName: jobs.name, queueName: queues.name, finalError: deadLetterQueue.finalError, movedAt: deadLetterQueue.movedAt })
        .from(deadLetterQueue)
        .innerJoin(jobs, eq(deadLetterQueue.jobId, jobs.id))
        .innerJoin(queues, eq(deadLetterQueue.queueId, queues.id))
        .where(and(inProject, eq(deadLetterQueue.reviewed, false)))
        .orderBy(desc(deadLetterQueue.movedAt))
        .limit(GROUPED_DEAD_LETTERS),
      recentJobs(db, projectId),
      db.select({ id: queues.id, name: queues.name, paused: queues.paused }).from(queues).where(inProject),
    ]);

  const online = projectWorkers.filter((w) => workerState(w, staleTimeoutMs) === "online");
  return {
    generatedAt: new Date(),
    windowHours,
    attention: {
      failingQueues: finished
        .filter((q) => q.failed > 0 && q.failed / (q.failed + q.completed) >= FAILING_SHARE)
        .map((q) => ({
          id: q.id,
          name: q.name,
          failed: q.failed,
          finished: q.failed + q.completed,
          lastError: q.last_error,
        })),
      stuckJobs: stuck,
      lostWorkers: lost,
      deadLetters: { ...(dlqCounts[0] ?? { unreviewed: 0, inWindow: 0 }), groups: groupDeadLetters(newestDlq) },
      pausedQueues: projectQueues
        .filter((q) => q.paused)
        .map((q) => ({ id: q.id, name: q.name, waiting: countsFor(byQueue, q.id).queued })),
    },
    totals: sumCounts(byQueue),
    window: {
      completed: finished.reduce((n, q) => n + q.completed, 0),
      failed: finished.reduce((n, q) => n + q.failed, 0),
      p50Ms: times.p50,
      p95Ms: times.p95,
    },
    workers: {
      online: online.length,
      busySlots: online.reduce((n, w) => n + w.currentJobs, 0),
      totalSlots: online.reduce((n, w) => n + w.concurrency, 0),
    },
    throughput: series,
    recentJobs: recent,
  };
}

function recentJobs(db: Db, projectId: string): Promise<JobListItem[]> {
  return db
    .select(jobListColumns)
    .from(jobs)
    .innerJoin(queues, eq(jobs.queueId, queues.id))
    .where(eq(queues.projectId, projectId))
    .orderBy(desc(jobs.updatedAt))
    .limit(10);
}

export async function getMetrics(db: Db, projectId: string, windowHours: number): Promise<Metrics> {
  const [byQueue, finished, times, series, errors] = await Promise.all([
    countJobsByQueue(db, projectId),
    finishedByQueue(db, projectId, windowHours),
    durations(db, projectId, windowHours),
    throughput(db, projectId, windowHours),
    db.execute<{ signature: string; n: number; example: string; last_seen: string }>(sql`
      SELECT e.error_signature AS signature, count(*)::int AS n,
             (array_agg(e.error_message ORDER BY e.completed_at DESC))[1] AS example,
             max(e.completed_at) AS last_seen
      FROM job_executions e
      JOIN jobs j ON j.id = e.job_id
      JOIN queues q ON q.id = j.queue_id
      WHERE q.project_id = ${projectId} AND e.status = 'failed' AND e.error_signature IS NOT NULL
        AND e.completed_at > now() - make_interval(hours => ${windowHours})
      GROUP BY e.error_signature ORDER BY n DESC, signature LIMIT 8
    `),
  ]);
  return {
    windowHours,
    jobs: sumCounts(byQueue),
    window: {
      completed: finished.reduce((n, q) => n + q.completed, 0),
      failed: finished.reduce((n, q) => n + q.failed, 0),
      avgMs: times.avg,
      p50Ms: times.p50,
      p95Ms: times.p95,
      p99Ms: times.p99,
    },
    throughput: series,
    queues: finished.map((q) => ({ id: q.id, name: q.name, completed: q.completed, failed: q.failed, p95Ms: q.p95_ms })),
    topErrors: errors.map((e) => ({ signature: e.signature, count: e.n, example: e.example, lastSeen: new Date(e.last_seen) })),
  };
}
