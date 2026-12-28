import { and, asc, between, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { z } from "zod/v4";
import { errorSignature } from "@job-scheduler/shared";
import {
  deadLetterQueue,
  jobExecutions,
  jobLogs,
  jobs,
  queues,
  workerHeartbeats,
  workers,
  type Db,
  type DbOrTx,
} from "@job-scheduler/shared/db";
import { capResult, collapseLogs, relativeTime, trimStack } from "./context";
import type { EvidenceLedger } from "./evidence";
import type { Failure } from "./failure";
import type { ToolDeclaration } from "./model";
import { toJsonSchema } from "./output";
import type { Redactor } from "./redact";

export interface ToolContext {
  db: Db;
  failure: Failure;
  ledger: EvidenceLedger;
  redactor: Redactor;
}

/** What a tool gets: the same context, inside a read-only transaction. */
type QueryContext = Omit<ToolContext, "db"> & { db: DbOrTx };

interface ToolOutput {
  data: Record<string, unknown>;
  /** One line for the timeline in the dashboard. */
  summary: string;
}

interface Tool<S extends z.ZodType = z.ZodType> {
  description: string;
  schema: S;
  run: (args: z.infer<S>, ctx: QueryContext) => Promise<ToolOutput>;
}

/** A mistake by the model, such as a wrong reference. It is told and can continue. */
class ToolInputError extends Error {}

const tool = <S extends z.ZodType>(definition: Tool<S>): Tool => definition as unknown as Tool;

const jobRef = z
  .string()
  .optional()
  .describe("A job reference from an earlier result, such as job_1a2b3c4d. Leave out for the job under investigation.");

/**
 * Resolves the optional job argument. Only jobs that an earlier result returned
 * are accepted, and those all came from queries limited to this project.
 */
function targetJob(ref: string | undefined, ctx: QueryContext): string {
  if (!ref) return ctx.failure.job.id;
  const record = ctx.ledger.lookup(ref);
  if (record?.type !== "job") throw new ToolInputError(`"${ref}" is not a job reference from an earlier result`);
  return record.id;
}

/** Condition that every job query carries. */
const inProject = (ctx: QueryContext) => eq(queues.projectId, ctx.failure.projectId);

export const TOOLS: Record<string, Tool> = {
  get_job_details: tool({
    description:
      "The job's payload with secrets removed, its status and attempts, and the queue's settings including the retry policy.",
    schema: z.strictObject({ job: jobRef }),
    run: async (args, ctx) => {
      const jobId = targetJob(args.job, ctx);
      const [row] = await ctx.db
        .select({ job: jobs, queue: queues })
        .from(jobs)
        .innerJoin(queues, eq(jobs.queueId, queues.id))
        .where(and(eq(jobs.id, jobId), inProject(ctx)));
      if (!row) throw new ToolInputError("Job not found");
      const { job, queue } = row;
      const policy = ctx.failure.queue.id === queue.id ? ctx.failure.retryPolicy : null;
      return {
        summary: `${job.name}, ${job.attemptCount} of ${job.maxAttempts} attempts used`,
        data: {
          ref: ctx.ledger.ref("job", job.id, job.id),
          name: job.name,
          status: job.status,
          attempts: job.attemptCount,
          maxAttempts: job.maxAttempts,
          created: relativeTime(job.createdAt, ctx.failure.failedAt),
          payload: job.payload,
          tags: job.tags?.length ? job.tags : undefined,
          queue: {
            name: queue.name,
            concurrencyLimit: queue.concurrencyLimit,
            paused: queue.paused,
            retryPolicy: policy
              ? { strategy: policy.strategy, initialDelayMs: policy.initialDelayMs, maxDelayMs: policy.maxDelayMs }
              : "default (exponential from 1s to 60s)",
          },
        },
      };
    },
  }),

  get_execution_history: tool({
    description: "Every attempt of the job in order: result, start, duration, worker, error and the useful stack frames.",
    schema: z.strictObject({ job: jobRef }),
    run: async (args, ctx) => {
      const jobId = targetJob(args.job, ctx);
      const rows = await ctx.db
        .select({ e: jobExecutions, worker: workers.hostname })
        .from(jobExecutions)
        .innerJoin(jobs, eq(jobExecutions.jobId, jobs.id))
        .innerJoin(queues, eq(jobs.queueId, queues.id))
        .leftJoin(workers, eq(jobExecutions.workerId, workers.id))
        .where(and(eq(jobExecutions.jobId, jobId), inProject(ctx)))
        .orderBy(asc(jobExecutions.startedAt))
        .limit(50);
      const failed = rows.filter((r) => r.e.status === "failed").length;
      return {
        summary: rows.length === 0 ? "No attempts recorded" : `${rows.length} attempts, ${failed} failed`,
        data: {
          attempts: rows.map(({ e, worker }) => ({
            ref: ctx.ledger.ref("execution", e.id, jobId),
            attempt: e.attemptNumber,
            status: e.status,
            started: relativeTime(e.startedAt, ctx.failure.failedAt),
            durationMs: e.durationMs,
            worker,
            error: e.errorMessage,
            stack: trimStack(e.errorStack),
          })),
        },
      };
    },
  }),

  get_job_logs: tool({
    description:
      "Log lines the job wrote, oldest first. Repeated lines are folded into one with a count. Filter by level or attempt to save space.",
    schema: z.strictObject({
      job: jobRef,
      level: z.enum(["debug", "info", "warn", "error"]).optional().describe("Lowest level to include."),
      attempt: z.number().int().min(1).optional().describe("Only this attempt."),
      limit: z.number().int().min(1).max(100).optional().describe("Most recent lines to return. Default 40."),
    }),
    run: async (args, ctx) => {
      const jobId = targetJob(args.job, ctx);
      const levels = (["debug", "info", "warn", "error"] as const).slice(
        ["debug", "info", "warn", "error"].indexOf(args.level ?? "debug")
      );
      const rows = await ctx.db
        .select({
          id: jobLogs.id,
          level: jobLogs.level,
          message: jobLogs.message,
          metadata: jobLogs.metadata,
          loggedAt: jobLogs.loggedAt,
          attempt: jobExecutions.attemptNumber,
        })
        .from(jobLogs)
        .innerJoin(jobs, eq(jobLogs.jobId, jobs.id))
        .innerJoin(queues, eq(jobs.queueId, queues.id))
        .leftJoin(jobExecutions, eq(jobLogs.executionId, jobExecutions.id))
        .where(
          and(
            eq(jobLogs.jobId, jobId),
            inProject(ctx),
            inArray(jobLogs.level, levels),
            args.attempt !== undefined ? eq(jobExecutions.attemptNumber, args.attempt) : undefined
          )
        )
        .orderBy(desc(jobLogs.loggedAt), desc(jobLogs.id))
        .limit(args.limit ?? 40);
      const lines = collapseLogs(rows.reverse());
      return {
        summary: rows.length === 0 ? "No log lines" : `${rows.length} log lines`,
        data: {
          lines: lines.map((l) => ({
            ref: ctx.ledger.ref("log", l.id, jobId),
            at: relativeTime(l.loggedAt, ctx.failure.failedAt),
            attempt: l.attempt,
            level: l.level,
            message: l.message,
            data: l.metadata ?? undefined,
            repeated: l.repeated > 1 ? l.repeated : undefined,
          })),
        },
      };
    },
  }),

  get_worker_health: tool({
    description:
      "The worker that ran an attempt: whether it was alive, its heartbeats around the end of that attempt, its load, and the job types it supports.",
    schema: z.strictObject({
      attempt: z.number().int().min(1).optional().describe("Attempt number. Default: the last one."),
    }),
    run: async (args, ctx) => {
      const [row] = await ctx.db
        .select({ e: jobExecutions, worker: workers })
        .from(jobExecutions)
        .leftJoin(workers, and(eq(jobExecutions.workerId, workers.id), eq(workers.projectId, ctx.failure.projectId)))
        .where(
          and(
            eq(jobExecutions.jobId, ctx.failure.job.id),
            args.attempt !== undefined ? eq(jobExecutions.attemptNumber, args.attempt) : undefined
          )
        )
        .orderBy(desc(jobExecutions.startedAt))
        .limit(1);
      if (!row) return { summary: "No attempt recorded", data: { note: "No matching attempt is recorded for this job." } };
      const attempt = { ref: ctx.ledger.ref("execution", row.e.id, ctx.failure.job.id), attempt: row.e.attemptNumber };
      if (!row.worker) {
        return { summary: "Worker no longer on record", data: { ...attempt, note: "The worker is not on record any more." } };
      }

      const end = row.e.completedAt ?? ctx.failure.failedAt;
      const windowMs = 120_000;
      const heartbeats = await ctx.db
        .select()
        .from(workerHeartbeats)
        .where(
          and(
            eq(workerHeartbeats.workerId, row.worker.id),
            between(workerHeartbeats.recordedAt, new Date(end.getTime() - windowMs), new Date(end.getTime() + windowMs))
          )
        )
        .orderBy(asc(workerHeartbeats.recordedAt))
        .limit(60);
      const lastBefore = heartbeats.filter((h) => h.recordedAt && h.recordedAt <= end).at(-1)?.recordedAt;
      const silentSeconds = lastBefore ? Math.round((end.getTime() - lastBefore.getTime()) / 1000) : null;
      const handlers = (row.worker.metadata as { handlers?: unknown } | null)?.handlers;
      return {
        summary:
          silentSeconds === null
            ? `${row.worker.hostname}: no heartbeats around the failure`
            : `${row.worker.hostname}: last heartbeat ${silentSeconds}s before the attempt ended`,
        data: {
          ...attempt,
          worker: row.worker.hostname,
          stoppedCleanly: row.worker.stoppedAt ? relativeTime(row.worker.stoppedAt, ctx.failure.failedAt) : false,
          secondsSilentWhenAttemptEnded: silentSeconds,
          concurrency: row.worker.concurrency,
          supportedJobTypes: Array.isArray(handlers) ? handlers : undefined,
          heartbeatWindow: "2 minutes either side of the end of the attempt",
          heartbeats: heartbeats.map((h) => ({
            at: relativeTime(h.recordedAt, ctx.failure.failedAt),
            activeJobs: h.currentJobs,
            memoryMb: h.memoryMb,
            cpuPercent: h.cpuPercent,
          })),
        },
      };
    },
  }),

  find_similar_failures: tool({
    description:
      "Other jobs in this project that failed with the same normalised error in the last 7 days, and whether jobs with the same name have succeeded since this failure.",
    schema: z.strictObject({ limit: z.number().int().min(1).max(20).optional().describe("Default 8.") }),
    run: async (args, ctx) => {
      const signature = errorSignature(ctx.failure.dlq.finalError);
      const matches = and(
        eq(jobExecutions.errorSignature, signature),
        ne(jobs.id, ctx.failure.job.id),
        inProject(ctx),
        sql`${jobExecutions.completedAt} > now() - interval '7 days'`
      );
      const [similar, [totals], [since]] = await Promise.all([
        ctx.db
          .select({
            jobId: jobs.id,
            name: jobs.name,
            queue: queues.name,
            status: jobs.status,
            attempts: sql<number>`count(*)::int`,
            last: sql<string>`max(${jobExecutions.completedAt})`,
          })
          .from(jobExecutions)
          .innerJoin(jobs, eq(jobExecutions.jobId, jobs.id))
          .innerJoin(queues, eq(jobs.queueId, queues.id))
          .where(matches)
          .groupBy(jobs.id, queues.name)
          .orderBy(desc(sql`max(${jobExecutions.completedAt})`))
          .limit(args.limit ?? 8),
        ctx.db
          .select({ jobs: sql<number>`count(DISTINCT ${jobs.id})::int` })
          .from(jobExecutions)
          .innerJoin(jobs, eq(jobExecutions.jobId, jobs.id))
          .innerJoin(queues, eq(jobs.queueId, queues.id))
          .where(matches),
        ctx.db
          .select({ n: sql<number>`count(*)::int`, last: sql<string | null>`max(${jobs.completedAt})` })
          .from(jobs)
          .innerJoin(queues, eq(jobs.queueId, queues.id))
          .where(
            and(
              inProject(ctx),
              eq(jobs.name, ctx.failure.job.name),
              eq(jobs.status, "completed"),
              sql`${jobs.completedAt} > ${ctx.failure.failedAt.toISOString()}`
            )
          ),
      ]);
      const count = totals?.jobs ?? 0;
      return {
        summary: count === 0 ? "No other job failed this way" : `${count} other jobs failed the same way`,
        data: {
          errorSignature: signature,
          otherJobsWithThisError: count,
          sameJobNameSucceededSince: since?.n ? { count: since.n, latest: relativeTime(since.last, ctx.failure.failedAt) } : 0,
          jobs: similar.map((s) => ({
            ref: ctx.ledger.ref("job", s.jobId, s.jobId),
            name: s.name,
            queue: s.queue,
            statusNow: s.status,
            failedAttempts: s.attempts,
            last: relativeTime(s.last, ctx.failure.failedAt),
          })),
        },
      };
    },
  }),

  get_queue_stats: tool({
    description:
      "How the job's queue was doing: finished and failed jobs in the hour before the failure and in the last 24 hours, and the backlog now.",
    schema: z.strictObject({}),
    run: async (_args, ctx) => {
      const queueId = ctx.failure.queue.id;
      const failedAt = ctx.failure.failedAt.toISOString();
      const [[row], reasons] = await Promise.all([
        ctx.db.execute<Record<"done_hour" | "failed_hour" | "done_day" | "failed_day" | "waiting" | "active", number>>(sql`
          SELECT count(*) FILTER (WHERE j.status = 'completed'
                   AND j.completed_at BETWEEN ${failedAt}::timestamptz - interval '1 hour' AND ${failedAt}::timestamptz)::int AS done_hour,
                 count(*) FILTER (WHERE j.status IN ('failed', 'dead')
                   AND j.failed_at BETWEEN ${failedAt}::timestamptz - interval '1 hour' AND ${failedAt}::timestamptz)::int AS failed_hour,
                 count(*) FILTER (WHERE j.status = 'completed' AND j.completed_at > now() - interval '24 hours')::int AS done_day,
                 count(*) FILTER (WHERE j.status IN ('failed', 'dead') AND j.failed_at > now() - interval '24 hours')::int AS failed_day,
                 count(*) FILTER (WHERE j.status = 'queued')::int AS waiting,
                 count(*) FILTER (WHERE j.status IN ('claimed', 'running'))::int AS active
          FROM jobs j JOIN queues q ON q.id = j.queue_id
          WHERE j.queue_id = ${queueId} AND q.project_id = ${ctx.failure.projectId}
        `),
        ctx.db
          .select({ error: deadLetterQueue.finalError, n: sql<number>`count(*)::int` })
          .from(deadLetterQueue)
          .innerJoin(queues, eq(deadLetterQueue.queueId, queues.id))
          .where(
            and(eq(deadLetterQueue.queueId, queueId), inProject(ctx), sql`${deadLetterQueue.movedAt} > now() - interval '24 hours'`)
          )
          .groupBy(deadLetterQueue.finalError)
          .orderBy(desc(sql`count(*)`))
          .limit(5),
      ]);
      const share = (failed: number, done: number) =>
        failed + done === 0 ? "no finished jobs" : `${Math.round((failed / (failed + done)) * 100)}% of ${failed + done}`;
      return {
        summary: `${ctx.failure.queue.name}: ${share(row!.failed_day, row!.done_day)} failed in 24 hours`,
        data: {
          queue: ctx.failure.queue.name,
          failedInHourBefore: share(row!.failed_hour, row!.done_hour),
          failedInLast24Hours: share(row!.failed_day, row!.done_day),
          waitingNow: row!.waiting,
          activeNow: row!.active,
          commonFinalErrors: reasons.map((r) => ({ error: r.error, jobs: r.n })),
        },
      };
    },
  }),
};

export const toolDeclarations: ToolDeclaration[] = Object.entries(TOOLS).map(([name, t]) => ({
  name,
  description: t.description,
  parameters: toJsonSchema(t.schema),
}));

export interface ToolRun {
  ok: boolean;
  summary: string;
  response: Record<string, unknown>;
}

/**
 * The only way a tool result reaches the model. Validation, redaction, the size
 * limit and evidence tracking all happen here, so a new tool cannot skip them.
 * PostgreSQL enforces that tools only read: the transaction is READ ONLY.
 */
export async function runTool(name: string, args: Record<string, unknown>, ctx: ToolContext): Promise<ToolRun> {
  const definition = Object.hasOwn(TOOLS, name) ? TOOLS[name] : undefined;
  const reject = (message: string): ToolRun => ({ ok: false, summary: message, response: { error: message } });
  if (!definition) return reject(`Unknown tool "${name.slice(0, 50)}"`);

  // Strict schemas: an extra argument, such as a project ID, is an error.
  const parsed = definition.schema.safeParse(args);
  if (!parsed.success) {
    return reject(`Invalid arguments: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`.trim()).join("; ")}`);
  }
  try {
    const { data, summary } = await ctx.db.transaction((tx) => definition.run(parsed.data, { ...ctx, db: tx }), {
      accessMode: "read only",
    });
    const safe = capResult(ctx.redactor.deep(data));
    ctx.ledger.markSeen(JSON.stringify(safe));
    return { ok: true, summary: ctx.redactor.text(summary), response: { untrusted_data: safe } };
  } catch (err) {
    if (err instanceof ToolInputError) return reject(err.message);
    throw err;
  }
}
