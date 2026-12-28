import { and, eq, lt, notInArray, sql } from "drizzle-orm";
import type { Logger } from "pino";
import { jobs, recoverJobs, workerHeartbeats, workers, type Db } from "@job-scheduler/shared/db";
import type { Executor } from "./executor";

interface HeartbeatOptions {
  db: Db;
  workerId: string;
  executor: Executor;
  concurrency: number;
  staleTimeoutMs: number;
  log: Logger;
}

export class Heartbeat {
  private timer: NodeJS.Timeout | null = null;
  private lastCpu = process.cpuUsage();
  private lastAt = process.hrtime.bigint();
  draining = false;

  constructor(private readonly options: HeartbeatOptions) {}

  start(intervalMs: number): void {
    this.timer = setInterval(() => {
      this.beat().catch((err) => this.options.log.error({ err }, "Heartbeat failed"));
    }, intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async beat(): Promise<void> {
    const { db, workerId, executor, concurrency } = this.options;
    const currentJobs = executor.activeCount;
    await db
      .update(workers)
      .set({
        lastHeartbeat: sql`now()`,
        currentJobs,
        status: this.draining ? "draining" : currentJobs >= concurrency ? "busy" : "idle",
      })
      .where(eq(workers.id, workerId));
    await db.insert(workerHeartbeats).values({
      workerId,
      currentJobs,
      memoryMb: Math.round((process.memoryUsage().rss / 1024 / 1024) * 10) / 10,
      cpuPercent: this.cpuPercent(),
    });
    await this.releaseOrphans();
  }

  /**
   * Hands back jobs that the database says we hold but that we are not running.
   * That happens when the database failed in the middle of a claim or a save.
   * Our heartbeat is healthy, so the API would never recover them.
   */
  private async releaseOrphans(): Promise<void> {
    const { db, workerId, executor, staleTimeoutMs, log } = this.options;
    const active = executor.activeJobIds;
    const { requeued, dead } = await recoverJobs(
      db,
      and(
        eq(jobs.workerId, workerId),
        lt(jobs.claimedAt, sql`now() - make_interval(secs => ${staleTimeoutMs / 1000})`),
        active.length > 0 ? notInArray(jobs.id, active) : undefined
      )!,
      "The worker lost track of this job after a database error."
    );
    if (requeued.length + dead.length > 0) log.warn({ requeued, dead }, "Released jobs this worker was not running");
  }

  private cpuPercent(): number {
    const cpu = process.cpuUsage(this.lastCpu);
    const now = process.hrtime.bigint();
    const elapsedUs = Number(now - this.lastAt) / 1000;
    this.lastCpu = process.cpuUsage();
    this.lastAt = now;
    return elapsedUs > 0 ? Math.round(((cpu.user + cpu.system) / elapsedUs) * 1000) / 10 : 0;
  }
}
