import type { Logger } from "pino";
import type { Db } from "@job-scheduler/shared/db";
import { claimJobs, type ClaimOptions } from "./claim";
import type { Executor } from "./executor";

interface PollerOptions extends Omit<ClaimOptions, "slots"> {
  db: Db;
  executor: Executor;
  concurrency: number;
  intervalMs: number;
  log: Logger;
}

/** Fills free slots with due jobs, then waits for the next interval. */
export class Poller {
  private stopped = false;
  private timer: NodeJS.Timeout | null = null;
  private current: Promise<void> = Promise.resolve();

  constructor(private readonly options: PollerOptions) {}

  start(): void {
    this.current = this.poll();
  }

  /** Resolves once no claim is in progress, so no job can arrive afterwards. */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await this.current;
  }

  private async poll(): Promise<void> {
    const { db, executor, concurrency, intervalMs, log } = this.options;
    try {
      const slots = concurrency - executor.activeCount;
      if (slots > 0) {
        for (const job of await claimJobs(db, { ...this.options, slots })) {
          log.info({ jobId: job.id, name: job.name }, "Job claimed");
          void executor.run(job);
        }
      }
    } catch (err) {
      log.error({ err }, "Could not claim jobs");
    }
    if (!this.stopped) {
      this.timer = setTimeout(() => {
        this.current = this.poll();
      }, intervalMs);
    }
  }
}
