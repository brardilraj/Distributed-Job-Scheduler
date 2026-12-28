import os from "node:os";
import { parseArgs } from "node:util";
import { intEnv, requireEnv } from "@job-scheduler/shared/db";

export interface WorkerConfig {
  name: string;
  concurrency: number;
  /** null means every queue in the project. */
  queues: string[] | null;
  apiUrl: string;
  apiKey: string;
  databaseUrl: string;
  pollIntervalMs: number;
  heartbeatIntervalMs: number;
  staleTimeoutMs: number;
  shutdownTimeoutMs: number;
  allowPrivateTargets: boolean;
}

export const USAGE = `Usage: npm run worker -- [options]

  --name <name>          Name shown in the dashboard   (WORKER_NAME, default: hostname)
  --concurrency <n>      Jobs to run at the same time  (WORKER_CONCURRENCY, default: 5)
  --queues <a,b>         Queues to watch               (WORKER_QUEUES, default: all in the project)
  --help                 Show this message`;

/** Command line flags win over environment variables. */
export function loadConfig(argv: string[]): WorkerConfig {
  const { values } = parseArgs({
    args: argv,
    options: {
      name: { type: "string" },
      concurrency: { type: "string" },
      queues: { type: "string" },
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    console.log(USAGE);
    process.exit(0);
  }

  const concurrency = values.concurrency !== undefined ? Number(values.concurrency) : intEnv("WORKER_CONCURRENCY", 5);
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 100) {
    throw new Error("--concurrency must be a whole number from 1 to 100");
  }

  const queues = (values.queues ?? process.env.WORKER_QUEUES ?? "")
    .split(",")
    .map((q) => q.trim())
    .filter((q) => q && q !== "*");

  return {
    name: values.name ?? (process.env.WORKER_NAME || os.hostname()),
    concurrency,
    queues: queues.length > 0 ? queues : null,
    apiUrl: (process.env.API_URL || "http://localhost:3001").replace(/\/$/, ""),
    apiKey: requireEnv("PROJECT_API_KEY"),
    databaseUrl: requireEnv("DATABASE_URL"),
    pollIntervalMs: intEnv("WORKER_POLL_INTERVAL_MS", 1000),
    heartbeatIntervalMs: intEnv("WORKER_HEARTBEAT_INTERVAL_MS", 5000),
    staleTimeoutMs: intEnv("WORKER_STALE_TIMEOUT_MS", 30000),
    shutdownTimeoutMs: intEnv("WORKER_SHUTDOWN_TIMEOUT_MS", 30000),
    allowPrivateTargets: process.env.ALLOW_PRIVATE_NETWORK_TARGETS === "true",
  };
}
