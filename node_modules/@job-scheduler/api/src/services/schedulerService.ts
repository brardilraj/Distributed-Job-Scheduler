// @ts-nocheck
import cron from "node-cron";
import { db } from "../db";
import { scheduledJobs, jobs, queues } from "../db/schema";
import { eq, and, lte } from "drizzle-orm";
import { jobService } from "./jobService";
import pino from "pino";

const log = pino({ name: "scheduler" });

export class SchedulerService {
  private tasks: Map<string, cron.ScheduledTask> = new Map();

  async start(): Promise<void> {
    log.info("Scheduler starting...");

    // Every minute: check and trigger scheduled cron jobs
    cron.schedule("* * * * *", () => this.triggerCronJobs());

    // Every 5 seconds: promote scheduled-status jobs whose run_at has passed
    cron.schedule("*/5 * * * * *", () => jobService.triggerScheduledJobs());

    // Every 30 seconds: recover stale jobs from dead workers
    cron.schedule("*/30 * * * * *", () => jobService.recoverStaleJobs());

    // Every hour: cleanup old heartbeats (keep last 24h)
    cron.schedule("0 * * * *", () => this.cleanupHeartbeats());

    log.info("Scheduler started");
  }

  /** Check all enabled cron schedules and spawn jobs for those past due */
  private async triggerCronJobs(): Promise<void> {
    const now = new Date();

    const due = await db
      .select()
      .from(scheduledJobs)
      .where(and(eq(scheduledJobs.enabled, true), lte(scheduledJobs.nextRunAt, now)));

    for (const schedule of due) {
      try {
        // Spawn a job instance
        await db.insert(jobs).values({
          queueId: schedule.queueId,
          name: schedule.name,
          payload: schedule.payload as any,
          maxAttempts: schedule.maxAttempts,
          status: "queued",
          runAt: now,
          cronExpression: schedule.cronExpression,
          scheduledJobId: schedule.id,
        });

        // Calculate next run time
        const nextRun = this.getNextCronDate(schedule.cronExpression);
        await db.update(scheduledJobs).set({
          lastRunAt: now,
          nextRunAt: nextRun,
          updatedAt: new Date(),
        }).where(eq(scheduledJobs.id, schedule.id));

        log.info({ scheduleId: schedule.id, name: schedule.name }, "Cron job triggered");
      } catch (err) {
        log.error({ err, scheduleId: schedule.id }, "Failed to trigger cron job");
      }
    }
  }

  /** Get the next date for a cron expression */
  private getNextCronDate(expression: string): Date {
    // node-cron doesn't expose next-run calculation directly
    // So we approximate using interval parsing
    // For production, use a library like 'cron-parser'
    const parts = expression.split(" ");
    if (parts.length === 5) {
      const [minute] = parts;
      if (minute === "*") return new Date(Date.now() + 60000); // every minute
      if (minute === "*/5") return new Date(Date.now() + 300000);
      if (minute === "*/15") return new Date(Date.now() + 900000);
      if (minute === "*/30") return new Date(Date.now() + 1800000);
    }
    return new Date(Date.now() + 3600000); // default: 1 hour
  }

  private async cleanupHeartbeats(): Promise<void> {
    await db.execute<void>(
      db
        .delete(require("../db/schema").workerHeartbeats)
        .$dynamic()
    );
    // Simpler: use raw SQL
    const { sql } = require("drizzle-orm");
    await db.execute(sql`
      DELETE FROM worker_heartbeats
      WHERE recorded_at < NOW() - INTERVAL '24 hours'
    `);
    log.debug("Cleaned up old heartbeat records");
  }
}

export const schedulerService = new SchedulerService();
