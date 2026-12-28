/** Turns a case into real database rows, so the agent's own tools run against it. */
import { randomUUID } from "node:crypto";
import { errorSignature } from "@job-scheduler/shared";
import {
  apiKeyColumns,
  deadLetterQueue,
  generateApiKey,
  jobExecutions,
  jobLogs,
  jobs,
  organizations,
  projects,
  queues,
  workerHeartbeats,
  workers,
  type Db,
} from "@job-scheduler/shared/db";
import type { EvalCase } from "./types";

export interface LoadedCase {
  projectId: string;
  dlqId: string;
  jobId: string;
  /** The text of every record that belongs to the case, by ID. */
  records: Map<string, string>;
}

/** Each case gets its own project, so cases cannot see each other's failures. */
export async function loadCase(db: Db, c: EvalCase): Promise<LoadedCase> {
  const records = new Map<string, string>();
  const failedAt = Date.now() - 10 * 60_000;
  const [org] = await db.insert(organizations).values({ name: c.id, slug: `${c.id}-${randomUUID()}` }).returning();
  const [project] = await db
    .insert(projects)
    .values({ orgId: org!.id, name: c.id, slug: "eval", ...apiKeyColumns(generateApiKey()) })
    .returning();
  const projectId = project!.id;
  const [queue] = await db.insert(queues).values({ projectId, name: "default" }).returning();
  const queueId = queue!.id;

  const workerIds = new Map<string, string>();
  for (const hostname of new Set(c.attempts.map((a) => a.worker ?? "worker-1"))) {
    const [worker] = await db
      .insert(workers)
      .values({ projectId, hostname, pid: 100, metadata: { handlers: c.handlers ?? ["http-request"] } })
      .returning();
    workerIds.set(hostname, worker!.id);
  }

  const last = c.attempts.at(-1)!;
  const finalError = last.error;
  const [job] = await db
    .insert(jobs)
    .values({
      queueId, name: c.job.name, payload: c.job.payload, status: "dead", attemptCount: c.attempts.length,
      maxAttempts: c.attempts.length, errorMessage: finalError, failedAt: new Date(failedAt),
      createdAt: new Date(failedAt - 120_000), runAt: new Date(failedAt - 120_000),
    })
    .returning();
  records.set(job!.id, `${c.job.name} ${JSON.stringify(c.job.payload)}`);

  let end = failedAt;
  for (let i = c.attempts.length - 1; i >= 0; i--) {
    const attempt = c.attempts[i]!;
    const start = end - attempt.durationMs;
    const [execution] = await db
      .insert(jobExecutions)
      .values({
        jobId: job!.id, workerId: workerIds.get(attempt.worker ?? "worker-1")!, attemptNumber: i + 1, status: "failed",
        startedAt: new Date(start), completedAt: new Date(end), durationMs: attempt.durationMs,
        errorMessage: attempt.error, errorStack: attempt.stack, errorSignature: errorSignature(attempt.error),
      })
      .returning();
    records.set(execution!.id, attempt.error ?? "");
    const lines = [
      ["info", `Attempt ${i + 1} of ${c.attempts.length} started`] as const,
      ...(attempt.logs ?? []),
      ["error", `Attempt ${i + 1} failed after ${attempt.durationMs}ms: ${attempt.error}`] as const,
    ];
    for (const [n, [level, message, metadata]] of lines.entries()) {
      const offset = n === lines.length - 1 ? attempt.durationMs : Math.min(n, attempt.durationMs);
      const [log] = await db
        .insert(jobLogs)
        .values({ jobId: job!.id, executionId: execution!.id, level, message, metadata, loggedAt: new Date(start + offset) })
        .returning();
      records.set(log!.id, `${message} ${metadata ? JSON.stringify(metadata) : ""}`);
    }
    end = start - 1000 * 2 ** i;
  }

  const lastWorker = workerIds.get(last.worker ?? "worker-1")!;
  for (const [secondsBefore, memoryMb] of c.heartbeats ?? []) {
    await db.insert(workerHeartbeats).values({
      workerId: lastWorker, recordedAt: new Date(failedAt - secondsBefore * 1000), currentJobs: 1, memoryMb, cpuPercent: 12,
    });
  }

  const [dlq] = await db
    .insert(deadLetterQueue)
    .values({
      jobId: job!.id, queueId, reason: "Max attempts exceeded", finalError, finalStack: last.stack,
      attemptCount: c.attempts.length, movedAt: new Date(failedAt),
    })
    .returning();

  const { sameError, succeededBefore = 0, succeededSince = 0 } = c.others ?? {};
  for (let i = 0; i < (sameError?.count ?? 0); i++) {
    const at = new Date(failedAt - (i - 1) * 20_000);
    const [other] = await db
      .insert(jobs)
      .values({ queueId, name: sameError!.name ?? c.job.name, status: "dead", attemptCount: 1, failedAt: at, errorMessage: finalError })
      .returning();
    records.set(other!.id, finalError ?? "");
    await db.insert(jobExecutions).values({
      jobId: other!.id, workerId: lastWorker, attemptNumber: 1, status: "failed", startedAt: at, completedAt: at,
      durationMs: last.durationMs, errorMessage: finalError, errorSignature: errorSignature(finalError),
    });
  }
  const successes = [
    ...Array.from({ length: succeededBefore }, (_, i) => failedAt - (i + 5) * 60_000),
    ...Array.from({ length: succeededSince }, (_, i) => failedAt + (i + 1) * 20_000),
  ];
  if (successes.length > 0) {
    await db.insert(jobs).values(
      successes.map((at) => ({
        queueId, name: c.job.name, status: "completed" as const, attemptCount: 1, completedAt: new Date(at), elapsedMs: 120,
      }))
    );
  }
  return { projectId, dlqId: dlq!.id, jobId: job!.id, records };
}
