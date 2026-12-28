import { and, eq, inArray, sql } from "drizzle-orm";
import { statusesThatCanBecome, type JobStatus } from "@job-scheduler/shared";
import {
  deadLetterQueue,
  jobs,
  notify,
  queues,
  retryPolicies,
  updateBatchProgress,
  type Db,
  type DbOrTx,
  type Job,
  type NewJob,
} from "@job-scheduler/shared/db";
import { badRequest, conflict, notFound } from "../errors";

const FALLBACK_MAX_ATTEMPTS = 3;

export interface JobInput {
  name: string;
  payload: Record<string, unknown>;
  priority: number;
  maxAttempts?: number;
  runAt?: string;
  delayMs?: number;
  idempotencyKey?: string;
  tags?: string[];
  dependsOn?: string[];
  metadata?: Record<string, unknown>;
}

/** Attempts come from the job, then the queue's retry policy, then a default. */
export async function defaultMaxAttempts(db: DbOrTx, queueId: string): Promise<number> {
  const [row] = await db
    .select({ maxAttempts: retryPolicies.maxAttempts })
    .from(queues)
    .innerJoin(retryPolicies, eq(queues.retryPolicyId, retryPolicies.id))
    .where(eq(queues.id, queueId));
  return row?.maxAttempts ?? FALLBACK_MAX_ATTEMPTS;
}

export function toNewJob(queueId: string, input: JobInput, maxAttempts: number, status: JobStatus, runAt: Date): NewJob {
  return {
    queueId,
    name: input.name,
    payload: input.payload,
    priority: input.priority,
    maxAttempts: input.maxAttempts ?? maxAttempts,
    status,
    runAt,
    idempotencyKey: input.idempotencyKey,
    tags: input.tags ?? [],
    dependsOn: input.dependsOn ?? [],
    metadata: input.metadata,
  };
}

export async function createJob(
  db: Db,
  projectId: string,
  queueId: string,
  input: JobInput
): Promise<{ job: Job; created: boolean }> {
  const now = Date.now();
  const runAt = input.delayMs !== undefined ? new Date(now + input.delayMs) : input.runAt ? new Date(input.runAt) : new Date(now);

  return db.transaction(async (tx) => {
    const waiting = await hasOpenDependencies(tx, projectId, input.dependsOn ?? []);
    const status: JobStatus = waiting || runAt.getTime() > now ? "scheduled" : "queued";

    const [job] = await tx
      .insert(jobs)
      .values(toNewJob(queueId, input, await defaultMaxAttempts(tx, queueId), status, runAt))
      // Two requests with the same key can arrive together. The unique index
      // decides which one wins, and the other one returns the winner's job.
      .onConflictDoNothing({ target: [jobs.queueId, jobs.idempotencyKey] })
      .returning();
    if (job) {
      await notify(tx, { type: "job.created", projectId, queueId, jobId: job.id });
      return { job, created: true };
    }

    const [existing] = await tx
      .select()
      .from(jobs)
      .where(and(eq(jobs.queueId, queueId), eq(jobs.idempotencyKey, input.idempotencyKey!)));
    if (!existing) throw conflict("A job with this idempotency key is being created. Try again.");
    return { job: existing, created: false };
  });
}

/** Dependencies must be in the same project, or their status would leak. */
async function hasOpenDependencies(tx: DbOrTx, projectId: string, ids: string[]): Promise<boolean> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return false;
  const found = await tx
    .select({ status: jobs.status })
    .from(jobs)
    .innerJoin(queues, eq(jobs.queueId, queues.id))
    .where(and(inArray(jobs.id, unique), eq(queues.projectId, projectId)));
  if (found.length !== unique.length) throw badRequest("dependsOn contains a job that is not in this project");
  return found.some((d) => d.status !== "completed");
}

export async function cancelJob(db: Db, projectId: string, jobId: string): Promise<void> {
  await db.transaction(async (tx) => {
    // The allowed statuses are part of the UPDATE, so a worker that claims the
    // job at the same moment cannot slip in between a check and the write.
    const [job] = await tx
      .update(jobs)
      .set({ status: "cancelled", updatedAt: sql`now()` })
      .where(and(eq(jobs.id, jobId), inArray(jobs.status, statusesThatCanBecome("cancelled"))))
      .returning();
    if (!job) throw await transitionError(tx, jobId, "cancelled");
    if (job.batchId) await updateBatchProgress(tx, job.batchId, projectId);
    await notify(tx, { type: "job.cancelled", projectId, queueId: job.queueId, jobId });
  });
}

/** Puts a finished job back in the queue with a full set of attempts. */
export async function requeueJob(db: Db, projectId: string, jobId: string): Promise<Job> {
  return db.transaction(async (tx) => {
    const [job] = await tx
      .update(jobs)
      .set({
        status: "queued",
        runAt: sql`now()`,
        attemptCount: 0,
        result: null,
        errorMessage: null,
        errorStack: null,
        elapsedMs: null,
        claimedAt: null,
        startedAt: null,
        completedAt: null,
        failedAt: null,
        workerId: null,
        currentExecutionId: null,
        updatedAt: sql`now()`,
      })
      .where(and(eq(jobs.id, jobId), inArray(jobs.status, ["failed", "dead", "cancelled"])))
      .returning();
    if (!job) throw await transitionError(tx, jobId, "queued");

    const closed = await tx
      .update(deadLetterQueue)
      .set({ requeuedAt: sql`now()`, reviewed: true })
      .where(and(eq(deadLetterQueue.jobId, jobId), eq(deadLetterQueue.reviewed, false)))
      .returning({ id: deadLetterQueue.id });
    for (const { id } of closed) await notify(tx, { type: "dlq.updated", projectId, dlqId: id, jobId });

    if (job.batchId) await updateBatchProgress(tx, job.batchId, projectId);
    await notify(tx, { type: "job.requeued", projectId, queueId: job.queueId, jobId });
    return job;
  });
}

async function transitionError(tx: DbOrTx, jobId: string, target: "cancelled" | "queued"): Promise<Error> {
  const [job] = await tx.select({ status: jobs.status }).from(jobs).where(eq(jobs.id, jobId));
  if (!job) return notFound("Job");
  return conflict(`A ${job.status} job cannot be ${target === "cancelled" ? "cancelled" : "retried"}`);
}
