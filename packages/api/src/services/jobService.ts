// @ts-nocheck
import { db } from "../db";
import { jobs, jobExecutions, jobLogs, deadLetterQueue, queues, workers, batchJobs } from "../db/schema";
import { eq, sql, and, inArray, lt } from "drizzle-orm";
import { wsManager } from "../websocket/wsManager";
import pino from "pino";

const log = pino({ name: "job-service" });

export class JobService {
  /**
   * Atomically claim a single job from a queue using SELECT FOR UPDATE SKIP LOCKED.
   * This is the critical section — prevents any duplicate execution.
   */
  async claimJob(queueId: string, workerId: string): Promise<typeof jobs.$inferSelect | null> {
    const result = await db.execute<typeof jobs.$inferSelect>(sql`
      WITH concurrency_check AS (
        SELECT q.concurrency_limit,
               COUNT(j.id) as running_count
        FROM queues q
        LEFT JOIN jobs j ON j.queue_id = q.id 
          AND j.status IN ('running', 'claimed')
        WHERE q.id = ${queueId}
          AND q.paused = false
        GROUP BY q.concurrency_limit
      ),
      claimable AS (
        SELECT j.id
        FROM jobs j
        CROSS JOIN concurrency_check cc
        WHERE j.queue_id = ${queueId}
          AND j.status = 'queued'
          AND j.run_at <= NOW()
          AND cc.running_count < cc.concurrency_limit
          AND (j.depends_on IS NULL OR j.depends_on = '{}' OR (
            SELECT bool_and(dep.status = 'completed')
            FROM jobs dep
            WHERE dep.id = ANY(j.depends_on)
          ))
        ORDER BY j.priority ASC, j.run_at ASC
        LIMIT 1
        FOR UPDATE SKIP LOCKED
      )
      UPDATE jobs
      SET
        status     = 'claimed',
        claimed_at = NOW(),
        worker_id  = ${workerId},
        updated_at = NOW()
      FROM claimable
      WHERE jobs.id = claimable.id
      RETURNING jobs.*
    `);

    if (!result || result.length === 0) return null;
    const job = result[0];

    wsManager.broadcast({ type: "job:claimed", data: { id: job.id, workerId } });
    return job;
  }

  /** Mark a job as started (running) and create execution record */
  async startJob(jobId: string, workerId: string, executionId: string): Promise<void> {
    await Promise.all([
      db.update(jobs).set({
        status: "running",
        startedAt: new Date(),
        attemptCount: sql`attempt_count + 1`,
        updatedAt: new Date(),
      }).where(eq(jobs.id, jobId)),

      db.insert(jobExecutions).values({
        id: executionId,
        jobId,
        workerId,
        attemptNumber: sql`(SELECT attempt_count FROM jobs WHERE id = ${jobId})` as any,
        status: "running",
        startedAt: new Date(),
      }),
    ]);

    wsManager.broadcast({ type: "job:started", data: { id: jobId, workerId } });
  }

  /** Complete a job successfully */
  async completeJob(
    jobId: string,
    executionId: string,
    result: object,
    elapsedMs: number
  ): Promise<void> {
    const now = new Date();

    await Promise.all([
      db.update(jobs).set({
        status: "completed",
        completedAt: now,
        result: result as any,
        elapsedMs,
        updatedAt: now,
      }).where(eq(jobs.id, jobId)),

      db.update(jobExecutions).set({
        status: "completed",
        completedAt: now,
        durationMs: elapsedMs,
        result: result as any,
      }).where(eq(jobExecutions.id, executionId)),
    ]);

    // Update batch progress if applicable
    const [job] = await db.select({ batchId: jobs.batchId }).from(jobs).where(eq(jobs.id, jobId)).limit(1);
    if (job?.batchId) {
      await this.updateBatchProgress(job.batchId);
    }

    // Check if any dependent jobs can now be unblocked
    await this.unblockDependentJobs(jobId);

    wsManager.broadcast({ type: "job:completed", data: { id: jobId, elapsedMs } });
  }

  /** Handle job failure with retry logic */
  async failJob(
    jobId: string,
    executionId: string,
    error: Error,
    elapsedMs: number
  ): Promise<void> {
    const now = new Date();
    const [job] = await db
      .select({
        attemptCount: jobs.attemptCount,
        maxAttempts: jobs.maxAttempts,
        queueId: jobs.queueId,
      })
      .from(jobs)
      .where(eq(jobs.id, jobId))
      .limit(1);

    if (!job) return;

    // Update execution record
    await db.update(jobExecutions).set({
      status: "failed",
      completedAt: now,
      durationMs: elapsedMs,
      errorMessage: error.message,
      errorStack: error.stack,
    }).where(eq(jobExecutions.id, executionId));

    const isExhausted = job.attemptCount >= job.maxAttempts;

    if (isExhausted) {
      // Move to Dead Letter Queue
      await this.moveToDlq(jobId, job.queueId, error, job.attemptCount);
    } else {
      // Retry with calculated delay
      const delay = this.calculateRetryDelay(job.attemptCount);
      const runAt = new Date(Date.now() + delay);

      await db.update(jobs).set({
        status: "queued",
        runAt,
        errorMessage: error.message,
        errorStack: error.stack,
        failedAt: now,
        claimedAt: null,
        startedAt: null,
        workerId: null,
        updatedAt: now,
      }).where(eq(jobs.id, jobId));

      log.warn({ jobId, attempt: job.attemptCount, delay }, "Job failed, retrying");
      wsManager.broadcast({ type: "job:retrying", data: { id: jobId, attempt: job.attemptCount, delay } });
    }
  }

  /** Move a job to the Dead Letter Queue */
  private async moveToDlq(
    jobId: string,
    queueId: string,
    error: Error,
    attemptCount: number
  ): Promise<void> {
    const [queue] = await db.select({ deadLetterQueueEnabled: queues.deadLetterQueueEnabled }).from(queues).where(eq(queues.id, queueId)).limit(1);

    await db.update(jobs).set({
      status: "dead",
      failedAt: new Date(),
      errorMessage: error.message,
      errorStack: error.stack,
      updatedAt: new Date(),
    }).where(eq(jobs.id, jobId));

    if (queue?.deadLetterQueueEnabled) {
      await db.insert(deadLetterQueue).values({
        jobId,
        queueId,
        reason: "Max attempts exceeded",
        finalError: error.message,
        finalStack: error.stack,
        attemptCount,
      });
    }

    log.error({ jobId, attemptCount }, "Job moved to dead letter queue");
    wsManager.broadcast({ type: "job:dead", data: { id: jobId } });
  }

  /** Calculate retry delay (exponential with jitter) */
  calculateRetryDelay(attempt: number, initialMs = 1000, maxMs = 60000, multiplier = 2): number {
    const delay = Math.min(initialMs * Math.pow(multiplier, attempt - 1), maxMs);
    // Add ±50% jitter
    return Math.round(delay * (0.5 + Math.random() * 0.5));
  }

  /** Unblock dependent jobs when a job completes */
  private async unblockDependentJobs(completedJobId: string): Promise<void> {
    // Find scheduled jobs that depend on this job
    const dependentJobs = await db.execute<{ id: string; depends_on: string[] }>(sql`
      SELECT id, depends_on
      FROM jobs
      WHERE status = 'scheduled'
        AND depends_on @> ARRAY[${completedJobId}]::uuid[]
    `);

    for (const depJob of dependentJobs) {
      // Check all deps are complete
      if (!depJob.depends_on || depJob.depends_on.length === 0) continue;
      const depJobIds = depJob.depends_on;

      const incompleteCount = await db.execute<{ count: number }>(sql`
        SELECT count(*) as count
        FROM jobs
        WHERE id = ANY(${depJobIds}::uuid[])
          AND status != 'completed'
      `);

      if (Number(incompleteCount[0]?.count ?? 1) === 0) {
        await db.update(jobs).set({
          status: "queued",
          runAt: new Date(),
          updatedAt: new Date(),
        }).where(eq(jobs.id, depJob.id));

        log.info({ jobId: depJob.id }, "Dependency resolved, job unblocked");
      }
    }
  }

  /** Update batch job progress */
  private async updateBatchProgress(batchId: string): Promise<void> {
    const [stats] = await db.execute<{ total: number; completed: number; failed: number }>(sql`
      SELECT
        count(*) as total,
        count(*) filter (where status = 'completed') as completed,
        count(*) filter (where status IN ('failed', 'dead')) as failed
      FROM jobs
      WHERE batch_id = ${batchId}
    `);

    if (!stats[0]) return;
    const { total, completed, failed } = stats[0];

    const isAllDone = Number(completed) + Number(failed) >= Number(total);
    await db.update(batchJobs).set({
      completedJobs: Number(completed),
      failedJobs: Number(failed),
      status: isAllDone
        ? Number(failed) > 0 ? "partial" : "completed"
        : "running",
      completedAt: isAllDone ? new Date() : null,
    }).where(eq(batchJobs.batchId as any, batchId));
  }

  /** Recover stale jobs from dead workers */
  async recoverStaleJobs(): Promise<number> {
    const staleThreshold = new Date(Date.now() - parseInt(process.env.WORKER_STALE_TIMEOUT_MS ?? "30000"));

    const result = await db.execute<{ id: string }>(sql`
      UPDATE jobs
      SET
        status     = 'queued',
        worker_id  = NULL,
        claimed_at = NULL,
        started_at = NULL,
        updated_at = NOW()
      WHERE status IN ('running', 'claimed')
        AND worker_id IN (
          SELECT id FROM workers
          WHERE last_heartbeat < ${staleThreshold}
        )
      RETURNING id
    `);

    const recovered = result?.length ?? 0;
    if (recovered > 0) {
      log.warn({ recovered }, "Recovered stale jobs from dead workers");
    }
    return recovered;
  }

  /** Enqueue scheduled jobs that are ready to run */
  async triggerScheduledJobs(): Promise<void> {
    // Find scheduled-status jobs that have passed their run_at
    await db.execute(sql`
      UPDATE jobs
      SET status = 'queued', updated_at = NOW()
      WHERE status = 'scheduled'
        AND run_at <= NOW()
        AND (depends_on IS NULL OR depends_on = '{}' OR (
          SELECT bool_and(dep.status = 'completed')
          FROM jobs dep
          WHERE dep.id = ANY(depends_on)
        ))
    `);
  }

  /** Add a log entry for a job */
  async addLog(
    jobId: string,
    level: "debug" | "info" | "warn" | "error",
    message: string,
    metadata?: object,
    executionId?: string
  ): Promise<void> {
    await db.insert(jobLogs).values({
      jobId,
      executionId,
      level,
      message,
      metadata: metadata as any,
    });
  }
}

export const jobService = new JobService();
