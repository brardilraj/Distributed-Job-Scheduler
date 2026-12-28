import { and, asc, eq, lt, lte, ne, sql } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import {
  jobs,
  notify,
  queues,
  recoverJobs,
  scheduledJobs,
  workers,
  type Db,
  type RecoveryResult,
} from "@job-scheduler/shared/db";
import type { DiagnosisService } from "../agent/service";
import { nextCronRun } from "./cron";

/** Queues delayed jobs that are due and jobs whose dependencies have finished. */
export async function promoteScheduledJobs(db: Db): Promise<number> {
  const rows = await db.execute(sql`
    UPDATE jobs AS waiting
    SET status = 'queued', updated_at = now()
    WHERE waiting.status = 'scheduled'
      AND waiting.run_at <= now()
      AND NOT EXISTS (
        SELECT 1 FROM jobs AS dep
        WHERE dep.id = ANY(waiting.depends_on) AND dep.status <> 'completed'
      )
    RETURNING waiting.id
  `);
  return rows.length;
}

/**
 * Creates a job for every cron schedule that is due. Each schedule is locked
 * and moved to its next time in the same transaction that creates the job, so
 * several API instances never fire it twice. If the API was down for a while,
 * a schedule fires once and then continues from now.
 */
export async function runDueSchedules(db: Db, now: Date = new Date()): Promise<number> {
  return db.transaction(async (tx) => {
    const due = await tx
      .select({ schedule: scheduledJobs, projectId: queues.projectId })
      .from(scheduledJobs)
      .innerJoin(queues, eq(scheduledJobs.queueId, queues.id))
      .where(and(eq(scheduledJobs.enabled, true), lte(scheduledJobs.nextRunAt, now)))
      .orderBy(asc(scheduledJobs.nextRunAt))
      .limit(100)
      .for("update", { of: scheduledJobs, skipLocked: true });

    for (const { schedule, projectId } of due) {
      const [job] = await tx
        .insert(jobs)
        .values({
          queueId: schedule.queueId,
          name: schedule.name,
          payload: schedule.payload,
          maxAttempts: schedule.maxAttempts,
          cronExpression: schedule.cronExpression,
          scheduledJobId: schedule.id,
          scheduledAt: schedule.nextRunAt,
        })
        .returning({ id: jobs.id });
      await tx
        .update(scheduledJobs)
        .set({ lastRunAt: now, nextRunAt: nextCronRun(schedule.cronExpression, schedule.timezone, now), updatedAt: now })
        .where(eq(scheduledJobs.id, schedule.id));
      await notify(tx, { type: "job.created", projectId, queueId: schedule.queueId, jobId: job!.id });
    }
    return due.length;
  });
}

/**
 * Finds workers whose heartbeat has stopped and takes their jobs back. All times
 * are compared inside Postgres, so clock differences between machines do not
 * matter.
 */
export async function recoverStaleJobs(db: Db, staleTimeoutMs: number): Promise<RecoveryResult> {
  const cutoff = sql`now() - make_interval(secs => ${staleTimeoutMs / 1000})`;
  const lost = await db
    .update(workers)
    .set({ status: "offline", currentJobs: 0 })
    .where(and(ne(workers.status, "offline"), lt(workers.lastHeartbeat, cutoff)))
    .returning({ id: workers.id, projectId: workers.projectId });
  for (const worker of lost) {
    await notify(db, { type: "worker.updated", projectId: worker.projectId, workerId: worker.id });
  }

  return recoverJobs(
    db,
    sql`NOT EXISTS (
      SELECT 1 FROM workers w
      WHERE w.id = ${jobs.workerId} AND w.last_heartbeat >= ${cutoff} AND w.stopped_at IS NULL
    )`,
    `Worker lost: no heartbeat for ${Math.round(staleTimeoutMs / 1000)}s while this job was running.`
  );
}

export async function deleteOldHeartbeats(db: Db): Promise<void> {
  await db.execute(sql`DELETE FROM worker_heartbeats WHERE recorded_at < now() - interval '7 days'`);
}

/** Runs the background loops. Returns a function that stops them. */
export function startMaintenance(
  db: Db,
  diagnosis: DiagnosisService,
  staleTimeoutMs: number,
  log: FastifyBaseLogger
): () => void {
  const timers: NodeJS.Timeout[] = [];
  const every = (ms: number, name: string, task: () => Promise<void>) => {
    let busy = false;
    timers.push(
      setInterval(async () => {
        if (busy) return; // the previous round is still going
        busy = true;
        try {
          await task();
        } catch (err) {
          log.error({ err }, `Background task failed: ${name}`);
        } finally {
          busy = false;
        }
      }, ms)
    );
  };

  every(1000, "promote scheduled jobs", async () => void (await promoteScheduledJobs(db)));
  every(5000, "run cron schedules", async () => {
    const fired = await runDueSchedules(db);
    if (fired > 0) log.info({ fired }, "Cron schedules fired");
  });
  every(Math.min(10_000, staleTimeoutMs), "recover jobs", async () => {
    const { requeued, dead } = await recoverStaleJobs(db, staleTimeoutMs);
    if (requeued.length + dead.length > 0) log.warn({ requeued, dead }, "Recovered jobs from lost workers");
  });
  every(30_000, "close interrupted diagnoses", () => diagnosis.failInterruptedRuns());
  every(3_600_000, "delete old heartbeats", () => deleteOldHeartbeats(db));

  return () => timers.forEach(clearInterval);
}
