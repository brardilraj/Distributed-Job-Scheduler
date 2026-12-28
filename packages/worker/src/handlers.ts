import type { LogLevel } from "@job-scheduler/shared";
import { createHttpRequestHandler } from "./httpRequest";

export interface JobContext {
  jobId: string;
  attempt: number;
  /** Adds a line to the job's log, visible in the dashboard and to the agent. */
  log: (level: LogLevel, message: string, metadata?: Record<string, unknown>) => Promise<void>;
}

/** Returns the job's result. Throwing fails the attempt. */
export type JobHandler = (payload: Record<string, unknown>, ctx: JobContext) => Promise<unknown>;

export class HandlerRegistry {
  constructor(private readonly handlers: Record<string, JobHandler>) {}

  get names(): string[] {
    return Object.keys(this.handlers);
  }

  /**
   * A job named `http-request:sync-orders` runs the `http-request` handler. The
   * part after the separator is a label for people.
   */
  find(jobName: string): JobHandler {
    const name = this.names.find((n) => jobName === n || jobName.startsWith(`${n}:`) || jobName.startsWith(`${n}-`));
    const handler = name === undefined ? undefined : this.handlers[name];
    if (!handler) {
      throw new Error(`No handler registered for job "${jobName}". This worker supports: ${this.names.join(", ")}`);
    }
    return handler;
  }
}

export function createHandlers(options: { allowPrivateTargets: boolean }): HandlerRegistry {
  return new HandlerRegistry({ "http-request": createHttpRequestHandler(options) });
}
