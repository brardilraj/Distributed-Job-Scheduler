// @ts-nocheck
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { sql } from "drizzle-orm";
import pino from "pino";

const log = pino({ name: "heartbeat" });

const connectionString = process.env.DATABASE_URL!;
const queryClient = postgres(connectionString, { max: 2 });
const db = drizzle(queryClient);

export class HeartbeatService {
  private intervalId: NodeJS.Timeout | null = null;
  private workerId: string;
  private getStats: () => { currentJobs: number; status: string };

  constructor(workerId: string, getStats: () => { currentJobs: number; status: string }) {
    this.workerId = workerId;
    this.getStats = getStats;
  }

  start(intervalMs: number = 5000): void {
    log.info({ workerId: this.workerId, intervalMs }, "Heartbeat started");

    this.intervalId = setInterval(async () => {
      try {
        await this.sendHeartbeat();
      } catch (err) {
        log.error({ err }, "Heartbeat failed");
      }
    }, intervalMs);
  }

  stop(): void {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }

  private async sendHeartbeat(): Promise<void> {
    const stats = this.getStats();
    const memUsage = process.memoryUsage();
    const memoryMb = memUsage.heapUsed / 1024 / 1024;

    await db.execute(sql`
      UPDATE workers
      SET
        last_heartbeat = NOW(),
        current_jobs = ${stats.currentJobs},
        status = ${stats.status}
      WHERE id = ${this.workerId}
    `);

    await db.execute(sql`
      INSERT INTO worker_heartbeats (worker_id, current_jobs, memory_mb, recorded_at)
      VALUES (${this.workerId}, ${stats.currentJobs}, ${memoryMb.toFixed(2)}, NOW())
    `);

    log.debug({ currentJobs: stats.currentJobs, memoryMb: memoryMb.toFixed(1) }, "Heartbeat sent");
  }
}
