import { and, asc, count, eq, exists, inArray, lte, sql } from "drizzle-orm";
import { ACTIVE_JOB_STATUSES } from "@job-scheduler/shared";
import { jobs, queues, type Db, type Job } from "@job-scheduler/shared/db";

/** A job this worker holds. `currentExecutionId` proves the claim is still ours. */
export type ClaimedJob = Job & { currentExecutionId: string };

export interface ClaimOptions {
  workerId: string;
  projectId: string;
  /** null means every queue in the project. */
  queueNames: string[] | null;
  /** How many jobs the worker can take right now. */
  slots: number;
}

/**
 * Claims up to `slots` jobs that are due, from the worker's own project only.
 * Queues are tried in priority order, jobs in priority order within a queue.
 */
export async function claimJobs(db: Db, options: ClaimOptions): Promise<ClaimedJob[]> {
  const { projectId, queueNames } = options;
  const due = db
    .select({ one: sql`1` })
    .from(jobs)
    .where(and(eq(jobs.queueId, queues.id), eq(jobs.status, "queued"), lte(jobs.runAt, sql`now()`)));

  const candidates = await db
    .select({ id: queues.id })
    .from(queues)
    .where(
      and(
        eq(queues.projectId, projectId),
        eq(queues.paused, false),
        queueNames ? inArray(queues.name, queueNames) : undefined,
        exists(due)
      )
    )
    .orderBy(asc(queues.priority), asc(queues.name));

  const claimed: ClaimedJob[] = [];
  for (const queue of candidates) {
    const slots = options.slots - claimed.length;
    if (slots <= 0) break;
    claimed.push(...(await claimFromQueue(db, queue.id, options.workerId, slots)));
  }
  return claimed;
}

/**
 * The concurrency limit is only correct if nobody else can claim between the
 * count and the claim, so claims on one queue are serialised by locking the
 * queue row. Three details matter:
 *
 * - The count is its own statement after the lock. In READ COMMITTED each
 *   statement gets a fresh snapshot, so it sees every claim that was committed
 *   before we got the lock. One big statement would use a snapshot from before.
 * - NO KEY UPDATE does not conflict with the foreign key check of an INSERT, so
 *   claiming never blocks new jobs from being added.
 * - SKIP LOCKED on the queue lets a busy worker move on to its next queue. On
 *   the jobs it skips rows that a recovery or cancel is changing.
 */
async function claimFromQueue(db: Db, queueId: string, workerId: string, slots: number): Promise<ClaimedJob[]> {
  return db.transaction(async (tx) => {
    const [queue] = await tx
      .select({ limit: queues.concurrencyLimit })
      .from(queues)
      .where(and(eq(queues.id, queueId), eq(queues.paused, false)))
      .for("no key update", { skipLocked: true });
    if (!queue) return [];

    const [active] = await tx
      .select({ n: count() })
      .from(jobs)
      .where(and(eq(jobs.queueId, queueId), inArray(jobs.status, [...ACTIVE_JOB_STATUSES])));
    const free = Math.min(slots, queue.limit - (active?.n ?? 0));
    if (free <= 0) return [];

    const next = await tx
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.queueId, queueId), eq(jobs.status, "queued"), lte(jobs.runAt, sql`now()`)))
      .orderBy(asc(jobs.priority), asc(jobs.runAt), asc(jobs.id))
      .limit(free)
      .for("update", { skipLocked: true });
    if (next.length === 0) return [];

    const rows = await tx
      .update(jobs)
      .set({
        status: "claimed",
        workerId,
        currentExecutionId: sql`gen_random_uuid()`,
        claimedAt: sql`now()`,
        updatedAt: sql`now()`,
      })
      .where(inArray(jobs.id, next.map((j) => j.id)))
      .returning();
    return rows as ClaimedJob[];
  });
}
