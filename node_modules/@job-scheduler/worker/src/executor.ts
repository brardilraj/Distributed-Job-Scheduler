// @ts-nocheck
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { sql, eq, inArray } from "drizzle-orm";
import pino from "pino";
import { v4 as uuidv4 } from "uuid";
import { getHandler } from "./handlers";
import { calculateDelay, DEFAULT_RETRY_POLICY } from "./retry";

const log = pino({ name: "executor" });

// Shared DB connection for worker
const connectionString = process.env.DATABASE_URL!;
const queryClient = postgres(connectionString, { max: 5 });
const db = drizzle(queryClient);

// Import schema types inline (avoids cross-package import complexity)
type Job = {
  id: string;
  queue_id: string;
  name: string;
  payload: Record<string, unknown>;
  status: string;
  attempt_count: number;
  max_attempts: number;
  run_at: Date;
  batch_id: string | null;
  depends_on: string[];
};

export class Executor {
  private activeJobs: Map<string, Promise<void>> = new Map();
  private workerId: string;

  constructor(workerId: string) {
    this.workerId = workerId;
  }

  /** Execute a job — full lifecycle from claimed → completed/failed */
  async execute(job: Job): Promise<void> {
    const executionId = uuidv4();
    const startTime = Date.now();

    log.info({ jobId: job.id, name: job.name, attempt: (job.attempt_count || 0) + 1 }, "Executing job");

    // Mark as running + create execution record
    await db.execute(sql`
      UPDATE jobs SET status = 'running', started_at = NOW(), attempt_count = attempt_count + 1, updated_at = NOW()
      WHERE id = ${job.id}
    `);

    await db.execute(sql`
      INSERT INTO job_executions (id, job_id, worker_id, attempt_number, status, started_at)
      VALUES (${executionId}, ${job.id}, ${this.workerId}, ${(job.attempt_count || 0) + 1}, 'running', NOW())
    `);

    // Log start
    await this.addLog(job.id, executionId, "info", `Job started (attempt ${(job.attempt_count || 0) + 1}/${job.max_attempts})`);

    try {
      // Get and run the handler
      const handler = getHandler(job.name);
      const result = await handler(job.payload, job.id);

      const elapsedMs = Date.now() - startTime;

      if (!result.success) {
        throw new Error((result as any).error ?? "Job handler returned failure");
      }

      // Mark completed
      await db.execute(sql`
        UPDATE jobs SET
          status = 'completed',
          completed_at = NOW(),
          result = ${JSON.stringify(result.data)}::jsonb,
          elapsed_ms = ${elapsedMs},
          updated_at = NOW()
        WHERE id = ${job.id}
      `);

      await db.execute(sql`
        UPDATE job_executions SET
          status = 'completed',
          completed_at = NOW(),
          duration_ms = ${elapsedMs},
          result = ${JSON.stringify(result.data)}::jsonb
        WHERE id = ${executionId}
      `);

      await this.addLog(job.id, executionId, "info", `Job completed in ${elapsedMs}ms`, { result: result.data });

      // Unblock dependent jobs
      await this.unblockDependents(job.id);

      // Update batch if needed
      if (job.batch_id) await this.updateBatchProgress(job.batch_id);

      log.info({ jobId: job.id, elapsedMs }, "Job completed");
    } catch (err) {
      const error = err as Error;
      const elapsedMs = Date.now() - startTime;

      await db.execute(sql`
        UPDATE job_executions SET
          status = 'failed',
          completed_at = NOW(),
          duration_ms = ${elapsedMs},
          error_message = ${error.message},
          error_stack = ${error.stack ?? ""}
        WHERE id = ${executionId}
      `);

      await this.addLog(job.id, executionId, "error", `Job failed: ${error.message}`, { stack: error.stack });

      const isExhausted = (job.attempt_count || 0) + 1 >= job.max_attempts;

      if (isExhausted) {
        // Move to DLQ
        await db.execute(sql`
          UPDATE jobs SET
            status = 'dead',
            failed_at = NOW(),
            error_message = ${error.message},
            error_stack = ${error.stack ?? ""},
            updated_at = NOW()
          WHERE id = ${job.id}
        `);

        // Check if queue has DLQ enabled
        const queueResult = await db.execute<{ dlq_enabled: boolean }>(sql`
          SELECT dlq_enabled FROM queues WHERE id = ${job.queue_id}
        `);

        if (queueResult[0]?.dlq_enabled) {
          await db.execute(sql`
            INSERT INTO dead_letter_queue (job_id, queue_id, reason, final_error, final_stack, attempt_count)
            VALUES (${job.id}, ${job.queue_id}, 'Max attempts exceeded', ${error.message}, ${error.stack ?? ""}, ${job.max_attempts})
            ON CONFLICT DO NOTHING
          `);
        }

        if (job.batch_id) await this.updateBatchProgress(job.batch_id);
        log.error({ jobId: job.id, attempts: job.max_attempts }, "Job exhausted — moved to DLQ");
      } else {
        // Retry with backoff
        const delay = calculateDelay(DEFAULT_RETRY_POLICY, (job.attempt_count || 0) + 1);
        const runAt = new Date(Date.now() + delay);

        await db.execute(sql`
          UPDATE jobs SET
            status = 'queued',
            run_at = ${runAt.toISOString()},
            error_message = ${error.message},
            error_stack = ${error.stack ?? ""},
            failed_at = NOW(),
            claimed_at = NULL,
            started_at = NULL,
            worker_id = NULL,
            updated_at = NOW()
          WHERE id = ${job.id}
        `);

        log.warn({ jobId: job.id, attempt: (job.attempt_count || 0) + 1, delay }, "Job failed — retrying");
      }
    } finally {
      this.activeJobs.delete(job.id);
    }
  }

  get activeCount(): number {
    return this.activeJobs.size;
  }

  startTracking(jobId: string, promise: Promise<void>): void {
    this.activeJobs.set(jobId, promise);
  }

  async waitForAll(): Promise<void> {
    await Promise.allSettled(Array.from(this.activeJobs.values()));
  }

  private async addLog(jobId: string, executionId: string, level: string, message: string, metadata?: object): Promise<void> {
    try {
      await db.execute(sql`
        INSERT INTO job_logs (job_id, execution_id, level, message, metadata)
        VALUES (${jobId}, ${executionId}, ${level}, ${message}, ${metadata ? JSON.stringify(metadata) : null}::jsonb)
      `);
    } catch {
      // Log failures should not interrupt job execution
    }
  }

  private async unblockDependents(completedJobId: string): Promise<void> {
    try {
      await db.execute(sql`
        UPDATE jobs
        SET status = 'queued', run_at = NOW(), updated_at = NOW()
        WHERE status = 'scheduled'
          AND depends_on @> ARRAY[${completedJobId}]::uuid[]
          AND (
            SELECT bool_and(dep.status = 'completed')
            FROM jobs dep
            WHERE dep.id = ANY(depends_on)
          )
      `);
    } catch (err) {
      log.warn({ err, completedJobId }, "Failed to unblock dependent jobs");
    }
  }

  private async updateBatchProgress(batchId: string): Promise<void> {
    try {
      await db.execute(sql`
        UPDATE batch_jobs
        SET
          completed_jobs = (SELECT count(*) FROM jobs WHERE batch_id = ${batchId} AND status = 'completed'),
          failed_jobs = (SELECT count(*) FROM jobs WHERE batch_id = ${batchId} AND status IN ('failed', 'dead')),
          status = CASE
            WHEN (
              SELECT count(*) FROM jobs WHERE batch_id = ${batchId} AND status NOT IN ('completed', 'failed', 'dead', 'cancelled')
            ) = 0 THEN
              CASE WHEN (SELECT count(*) FROM jobs WHERE batch_id = ${batchId} AND status IN ('failed', 'dead')) > 0
                THEN 'partial' ELSE 'completed' END
            ELSE 'running'
          END
        WHERE id = (SELECT id FROM batch_jobs WHERE batch_id = ${batchId} LIMIT 1)
      `);
    } catch (err) {
      log.warn({ err, batchId }, "Failed to update batch progress");
    }
  }
}
