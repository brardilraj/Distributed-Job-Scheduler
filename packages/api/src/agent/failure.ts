import { and, eq } from "drizzle-orm";
import { deadLetterQueue, jobs, queues, retryPolicies, type Db } from "@job-scheduler/shared/db";
import { truncate } from "./context";
import type { Redactor } from "./redact";

/** The failure under investigation. Loaded by the server, never chosen by the model. */
export async function loadFailure(db: Db, projectId: string, dlqId: string) {
  const [failure] = await db
    .select({ dlq: deadLetterQueue, job: jobs, queue: queues, retryPolicy: retryPolicies })
    .from(deadLetterQueue)
    .innerJoin(jobs, eq(deadLetterQueue.jobId, jobs.id))
    .innerJoin(queues, eq(deadLetterQueue.queueId, queues.id))
    .leftJoin(retryPolicies, eq(queues.retryPolicyId, retryPolicies.id))
    .where(and(eq(deadLetterQueue.id, dlqId), eq(queues.projectId, projectId)));
  return failure ? { ...failure, projectId, failedAt: failure.dlq.movedAt ?? new Date() } : null;
}
export type Failure = NonNullable<Awaited<ReturnType<typeof loadFailure>>>;

/**
 * The first message. Deliberately short: enough to form a hypothesis, while the
 * details stay behind the tools. It has no refs, so evidence can only come from
 * records the agent fetched itself.
 */
export function failureSummary(failure: Failure, redactor: Redactor): string {
  const facts = redactor.deep({
    jobName: truncate(failure.job.name, 200),
    queue: failure.queue.name,
    attempts: `${failure.dlq.attemptCount} of ${failure.job.maxAttempts}`,
    movedToDeadLetterBecause: failure.dlq.reason,
    finalError: truncate(failure.dlq.finalError ?? "(no error recorded)", 500),
  });
  // "<" is escaped so that text inside the block cannot close it.
  const data = JSON.stringify(facts, null, 2).replace(/</g, "\\u003c");
  return `Diagnose this failed job. Times in tool results are relative to the moment it was moved to the dead letter queue.\n\n<untrusted_data>\n${data}\n</untrusted_data>`;
}
