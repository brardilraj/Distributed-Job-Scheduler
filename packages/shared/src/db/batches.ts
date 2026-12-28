import { eq, sql } from "drizzle-orm";
import type { DbOrTx } from "./client";
import { batchJobs } from "./schema";
import { notify } from "./notify";

/**
 * Recounts a batch from its jobs. The batch row is locked first, so two jobs
 * that finish together cannot both write a count that misses the other one.
 * Must run inside the transaction that changed the job.
 */
export async function updateBatchProgress(tx: DbOrTx, batchId: string, projectId: string): Promise<void> {
  const [batch] = await tx
    .select({ id: batchJobs.id })
    .from(batchJobs)
    .where(eq(batchJobs.id, batchId))
    .for("update");
  if (!batch) return;

  const [counts] = await tx.execute<{ completed: number; failed: number; open: number }>(sql`
    SELECT count(*) FILTER (WHERE status = 'completed')::int                                          AS completed,
           count(*) FILTER (WHERE status IN ('failed', 'dead', 'cancelled'))::int                     AS failed,
           count(*) FILTER (WHERE status NOT IN ('completed', 'failed', 'dead', 'cancelled'))::int    AS open
    FROM jobs WHERE batch_id = ${batchId}
  `);
  if (!counts) return;

  const done = counts.open === 0;
  await tx
    .update(batchJobs)
    .set({
      completedJobs: counts.completed,
      failedJobs: counts.failed,
      status: done ? (counts.failed > 0 ? "partial" : "completed") : "running",
      completedAt: done ? sql`now()` : null,
    })
    .where(eq(batchJobs.id, batchId));
  await notify(tx, { type: "batch.updated", projectId, batchId });
}
