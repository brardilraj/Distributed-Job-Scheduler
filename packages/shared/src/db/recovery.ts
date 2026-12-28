import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import type { DbOrTx } from "./client";
import { deadLetterQueue, jobExecutions, jobLogs, jobs, queues } from "./schema";
import { notify } from "./notify";
import { errorSignature } from "../errorSignature";
import { ACTIVE_JOB_STATUSES } from "../status";
import { updateBatchProgress } from "./batches";

export interface RecoveryResult {
  requeued: string[];
  dead: string[];
}

/**
 * Takes active jobs back from a worker that can no longer finish them.
 *
 * The interrupted attempt counts as a failed attempt. Without that, a job that
 * crashes every worker it touches would be recovered and re-run for ever.
 *
 * `which` selects the jobs, `reason` is recorded in the execution and the log.
 * Rows are locked with SKIP LOCKED, so several API instances can run this at
 * once. Clearing current_execution_id is what stops the old worker, if it is
 * still alive, from writing a result later.
 */
export async function recoverJobs(db: DbOrTx, which: SQL, reason: string): Promise<RecoveryResult> {
  return db.transaction(async (tx) => {
    const lost = await tx
      .select({ job: jobs, projectId: queues.projectId, dlqEnabled: queues.deadLetterQueueEnabled })
      .from(jobs)
      .innerJoin(queues, eq(jobs.queueId, queues.id))
      .where(and(inArray(jobs.status, [...ACTIVE_JOB_STATUSES]), which))
      .for("update", { of: jobs, skipLocked: true });

    const result: RecoveryResult = { requeued: [], dead: [] };
    for (const { job, projectId, dlqEnabled } of lost) {
      const executionId = job.status === "running" ? job.currentExecutionId : null;
      if (executionId) {
        await tx
          .update(jobExecutions)
          .set({
            status: "failed",
            completedAt: sql`now()`,
            durationMs: sql`(extract(epoch from now() - ${jobExecutions.startedAt}) * 1000)::bigint`,
            errorMessage: reason,
            errorSignature: errorSignature(reason),
          })
          .where(and(eq(jobExecutions.id, executionId), eq(jobExecutions.status, "running")));
      }

      const exhausted = job.status === "running" && job.attemptCount >= job.maxAttempts;
      await tx.insert(jobLogs).values({
        jobId: job.id,
        executionId,
        level: exhausted ? "error" : "warn",
        message: exhausted ? `${reason} No attempts left.` : `${reason} Job returned to the queue.`,
        metadata: { workerId: job.workerId, attempt: job.attemptCount },
      });

      await tx
        .update(jobs)
        .set({
          status: exhausted ? (dlqEnabled ? "dead" : "failed") : "queued",
          runAt: sql`now()`,
          workerId: null,
          currentExecutionId: null,
          claimedAt: null,
          startedAt: null,
          errorMessage: reason,
          errorStack: null,
          failedAt: exhausted ? sql`now()` : job.failedAt,
          updatedAt: sql`now()`,
        })
        .where(eq(jobs.id, job.id));

      if (exhausted && dlqEnabled) {
        await tx.insert(deadLetterQueue).values({
          jobId: job.id,
          queueId: job.queueId,
          reason: "Worker lost on the final attempt",
          finalError: reason,
          attemptCount: job.attemptCount,
        });
      }
      if (exhausted && job.batchId) await updateBatchProgress(tx, job.batchId, projectId);

      await notify(tx, {
        type: exhausted ? (dlqEnabled ? "job.dead" : "job.failed") : "job.recovered",
        projectId,
        queueId: job.queueId,
        jobId: job.id,
      });
      (exhausted ? result.dead : result.requeued).push(job.id);
    }
    return result;
  });
}
