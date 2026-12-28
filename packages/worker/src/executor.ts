import { and, eq, sql } from "drizzle-orm";
import type { Logger } from "pino";
import {
  calculateDelay,
  DEFAULT_RETRY_POLICY,
  errorSignature,
  type JobFlowEventType,
  type LogLevel,
} from "@job-scheduler/shared";
import {
  deadLetterQueue,
  jobExecutions,
  jobLogs,
  jobs,
  notify,
  queues,
  retryPolicies,
  updateBatchProgress,
  type Db,
  type DbOrTx,
} from "@job-scheduler/shared/db";
import type { ClaimedJob } from "./claim";
import type { HandlerRegistry } from "./handlers";

interface ExecutorOptions {
  db: Db;
  workerId: string;
  projectId: string;
  handlers: HandlerRegistry;
  log: Logger;
}

type Outcome = { ok: true; data: unknown } | { ok: false; error: Error };

/** Waits between attempts to save a result while the database is unreachable. */
const SAVE_RETRY_DELAYS_MS = [200, 500, 1000, 2000, 5000];

export class Executor {
  private readonly active = new Map<string, Promise<void>>();

  constructor(private readonly options: ExecutorOptions) {}

  get activeCount(): number {
    return this.active.size;
  }

  get activeJobIds(): string[] {
    return [...this.active.keys()];
  }

  async waitForAll(): Promise<void> {
    await Promise.allSettled(this.active.values());
  }

  /**
   * Runs a claimed job. Never throws, and always frees its slot, whatever goes
   * wrong. If the database fails in the middle, the job stays marked as ours
   * and the next heartbeat hands it back to the queue.
   */
  run(job: ClaimedJob): Promise<void> {
    const promise = this.execute(job)
      .catch((err) => this.options.log.error({ err, jobId: job.id }, "Could not process job"))
      .finally(() => this.active.delete(job.id));
    this.active.set(job.id, promise);
    return promise;
  }

  private async execute(job: ClaimedJob): Promise<void> {
    const attempt = await this.start(job);
    if (attempt === null) {
      this.options.log.warn({ jobId: job.id }, "Job was taken back before it started");
      return;
    }

    const startedAt = Date.now();
    const outcome = await this.runHandler(job, attempt);
    const elapsedMs = Date.now() - startedAt;

    const saved = await this.withRetry(() =>
      outcome.ok
        ? this.complete(job, attempt, outcome.data, elapsedMs)
        : this.fail(job, attempt, outcome.error, elapsedMs)
    );
    if (!saved) {
      // The job was recovered while we were working, so another worker owns it.
      this.options.log.warn({ jobId: job.id, attempt }, "Result discarded: this worker no longer owns the job");
    }
  }

  /** Every write after the claim is conditional on the claim still being ours. */
  private owned(job: ClaimedJob, status: "claimed" | "running") {
    return and(eq(jobs.id, job.id), eq(jobs.currentExecutionId, job.currentExecutionId), eq(jobs.status, status));
  }

  /** Returns the attempt number, or null if the claim is gone. */
  private async start(job: ClaimedJob): Promise<number | null> {
    return this.options.db.transaction(async (tx) => {
      const [row] = await tx
        .update(jobs)
        .set({
          status: "running",
          startedAt: sql`now()`,
          attemptCount: sql`${jobs.attemptCount} + 1`,
          updatedAt: sql`now()`,
        })
        .where(this.owned(job, "claimed"))
        .returning({ attempt: jobs.attemptCount });
      if (!row) return null;

      await tx.insert(jobExecutions).values({
        id: job.currentExecutionId,
        jobId: job.id,
        workerId: this.options.workerId,
        attemptNumber: row.attempt,
        status: "running",
      });
      await this.addLog(tx, job, "info", `Attempt ${row.attempt} of ${job.maxAttempts} started`);
      await this.publish(tx, job, "job.started");
      return row.attempt;
    });
  }

  private async runHandler(job: ClaimedJob, attempt: number): Promise<Outcome> {
    try {
      const handler = this.options.handlers.find(job.name);
      const data = await handler(job.payload, {
        jobId: job.id,
        attempt,
        // A log line that cannot be saved must not fail the job.
        log: (level, message, metadata) =>
          this.addLog(this.options.db, job, level, message, metadata).catch((err) =>
            this.options.log.warn({ err, jobId: job.id }, "Could not save job log")
          ),
      });
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err : new Error(String(err)) };
    }
  }

  private async complete(job: ClaimedJob, attempt: number, data: unknown, elapsedMs: number): Promise<boolean> {
    return this.options.db.transaction(async (tx) => {
      const updated = await tx
        .update(jobs)
        .set({
          status: "completed",
          completedAt: sql`now()`,
          result: data ?? null,
          elapsedMs,
          errorMessage: null,
          errorStack: null,
          currentExecutionId: null,
          updatedAt: sql`now()`,
        })
        .where(this.owned(job, "running"))
        .returning({ id: jobs.id });
      if (updated.length === 0) return false;

      await tx
        .update(jobExecutions)
        .set({ status: "completed", completedAt: sql`now()`, durationMs: elapsedMs, result: data ?? null })
        .where(eq(jobExecutions.id, job.currentExecutionId));
      await this.addLog(tx, job, "info", `Attempt ${attempt} completed in ${elapsedMs}ms`);
      await this.releaseDependents(tx, job.id);
      if (job.batchId) await updateBatchProgress(tx, job.batchId, this.options.projectId);
      await this.publish(tx, job, "job.completed");
      return true;
    });
  }

  private async fail(job: ClaimedJob, attempt: number, error: Error, elapsedMs: number): Promise<boolean> {
    return this.options.db.transaction(async (tx) => {
      const [queue] = await tx
        .select({ dlqEnabled: queues.deadLetterQueueEnabled, policy: retryPolicies })
        .from(queues)
        .leftJoin(retryPolicies, eq(queues.retryPolicyId, retryPolicies.id))
        .where(eq(queues.id, job.queueId));

      const exhausted = attempt >= job.maxAttempts;
      const delayMs = exhausted ? 0 : calculateDelay(queue?.policy ?? DEFAULT_RETRY_POLICY, attempt);
      const status = !exhausted ? "queued" : queue?.dlqEnabled ? "dead" : "failed";

      const updated = await tx
        .update(jobs)
        .set({
          status,
          errorMessage: error.message,
          errorStack: error.stack ?? null,
          failedAt: sql`now()`,
          elapsedMs,
          currentExecutionId: null,
          updatedAt: sql`now()`,
          ...(exhausted
            ? {}
            : {
                runAt: sql`now() + make_interval(secs => ${delayMs / 1000})`,
                workerId: null,
                claimedAt: null,
                startedAt: null,
              }),
        })
        .where(this.owned(job, "running"))
        .returning({ id: jobs.id });
      if (updated.length === 0) return false;

      await tx
        .update(jobExecutions)
        .set({
          status: "failed",
          completedAt: sql`now()`,
          durationMs: elapsedMs,
          errorMessage: error.message,
          errorStack: error.stack ?? null,
          errorSignature: errorSignature(error.message),
        })
        .where(eq(jobExecutions.id, job.currentExecutionId));
      await this.addLog(tx, job, "error", `Attempt ${attempt} failed after ${elapsedMs}ms: ${error.message}`);

      if (!exhausted) {
        await this.addLog(tx, job, "info", `Retrying in ${delayMs}ms`, { delayMs });
        await this.publish(tx, job, "job.retrying");
        return true;
      }

      if (status === "dead") {
        await tx.insert(deadLetterQueue).values({
          jobId: job.id,
          queueId: job.queueId,
          reason: "Max attempts exceeded",
          finalError: error.message,
          finalStack: error.stack ?? null,
          attemptCount: attempt,
        });
        await this.addLog(tx, job, "error", `No attempts left. Moved to the dead letter queue.`);
      }
      if (job.batchId) await updateBatchProgress(tx, job.batchId, this.options.projectId);
      await this.publish(tx, job, status === "dead" ? "job.dead" : "job.failed");
      return true;
    });
  }

  /** Queues jobs that were waiting for this one, once all their dependencies are complete. */
  private async releaseDependents(tx: DbOrTx, jobId: string): Promise<void> {
    await tx.execute(sql`
      UPDATE jobs AS waiting
      SET status = 'queued', updated_at = now()
      WHERE waiting.status = 'scheduled'
        AND waiting.run_at <= now()
        AND ${jobId}::uuid = ANY(waiting.depends_on)
        AND NOT EXISTS (
          SELECT 1 FROM jobs AS dep
          WHERE dep.id = ANY(waiting.depends_on) AND dep.status <> 'completed'
        )
    `);
  }

  private async addLog(
    db: DbOrTx,
    job: ClaimedJob,
    level: LogLevel,
    message: string,
    metadata?: Record<string, unknown>
  ): Promise<void> {
    await db.insert(jobLogs).values({
      jobId: job.id,
      executionId: job.currentExecutionId,
      level,
      message,
      metadata,
      // now() is fixed for a whole transaction. The real clock keeps lines in order.
      loggedAt: sql`clock_timestamp()`,
    });
  }

  private publish(tx: DbOrTx, job: ClaimedJob, type: JobFlowEventType): Promise<void> {
    return notify(tx, { type, projectId: this.options.projectId, queueId: job.queueId, jobId: job.id });
  }

  private async withRetry<T>(save: () => Promise<T>): Promise<T> {
    for (const delayMs of SAVE_RETRY_DELAYS_MS) {
      try {
        return await save();
      } catch (err) {
        this.options.log.warn({ err, delayMs }, "Could not save the result, trying again");
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
    return save();
  }
}
