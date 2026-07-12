// @ts-nocheck
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { sql } from "drizzle-orm";
import pino from "pino";

const log = pino({ name: "poller" });

const connectionString = process.env.DATABASE_URL!;
const queryClient = postgres(connectionString, { max: 10 });
const db = drizzle(queryClient);

type ClaimedJob = {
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

export class Poller {
  private queueNames: string[];
  private workerId: string;
  private pollIntervalMs: number;
  private running: boolean = false;
  private pollTimer: NodeJS.Timeout | null = null;

  constructor(workerId: string, queueNames: string[], pollIntervalMs: number = 1000) {
    this.workerId = workerId;
    this.queueNames = queueNames;
    this.pollIntervalMs = pollIntervalMs;
  }

  start(onJob: (job: ClaimedJob) => Promise<void>, canAcceptMore: () => boolean): void {
    this.running = true;
    this.poll(onJob, canAcceptMore);
  }

  private poll(onJob: (job: ClaimedJob) => Promise<void>, canAcceptMore: () => boolean): void {
    if (!this.running) return;

    this.pollTimer = setTimeout(async () => {
      try {
        if (canAcceptMore()) {
          const job = await this.claimJob();
          if (job) {
            log.info({ jobId: job.id, name: job.name }, "Job claimed");
            onJob(job).catch((err) =>
              log.error({ err, jobId: job.id }, "Unexpected executor error")
            );
          }
        }
      } catch (err) {
        log.error({ err }, "Poll cycle error");
      }

      // Schedule next poll
      this.poll(onJob, canAcceptMore);
    }, this.pollIntervalMs);
  }

  /**
   * Atomically claim a single job using SELECT FOR UPDATE SKIP LOCKED.
   * This is the core of correctness — zero duplicate execution guarantee.
   */
  private async claimJob(): Promise<ClaimedJob | null> {
    // Get queue IDs for this worker's configured queue names
    const queueResult = await db.execute<{ id: string }>(sql`
      SELECT id FROM queues
      WHERE name IN (${sql.join(this.queueNames.map(q => sql`${q}`), sql`, `)})
        AND paused = false
    `);

    if (!queueResult || queueResult.length === 0) return null;

    const queueIds = queueResult.map((r) => r.id);
    log.info({ queueIds }, "Poller queueIds");

    // Atomic claim with FOR UPDATE SKIP LOCKED
    const result = await db.execute<ClaimedJob>(sql`
      WITH concurrency_check AS (
        SELECT
          q.id as queue_id,
          q.concurrency_limit,
          COUNT(j_running.id) as running_count
        FROM queues q
        LEFT JOIN jobs j_running ON j_running.queue_id = q.id
          AND j_running.status IN ('running', 'claimed')
        WHERE q.id IN (${sql.join(queueIds.map(id => sql`${id}::uuid`), sql`, `)})
          AND q.paused = false
        GROUP BY q.id, q.concurrency_limit
      ),
      claimable AS (
        SELECT j.id
        FROM jobs j
        INNER JOIN concurrency_check cc ON cc.queue_id = j.queue_id
        WHERE j.queue_id IN (${sql.join(queueIds.map(id => sql`${id}::uuid`), sql`, `)})
          AND j.status = 'queued'
          AND j.run_at <= NOW()
          AND cc.running_count < cc.concurrency_limit
          AND (
            j.depends_on IS NULL OR
            j.depends_on = '{}'::uuid[]
            OR (
              SELECT bool_and(dep.status = 'completed')
              FROM jobs dep
              WHERE dep.id = ANY(j.depends_on)
            )
          )
        ORDER BY j.priority ASC, j.run_at ASC
        LIMIT 1
        FOR UPDATE OF j SKIP LOCKED
      )
      UPDATE jobs
      SET
        status     = 'claimed',
        claimed_at = NOW(),
        worker_id  = ${this.workerId},
        updated_at = NOW()
      FROM claimable
      WHERE jobs.id = claimable.id
      RETURNING jobs.*
    `);

    return result?.[0] ?? null;
  }

  stop(): void {
    this.running = false;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
  }
}
