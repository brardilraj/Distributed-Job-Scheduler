// @ts-nocheck
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { sql } from "drizzle-orm";
import pino from "pino";
import { v4 as uuidv4 } from "uuid";
import path from "path";
import dotenv from "dotenv";

import { Poller } from "./poller";
import { Executor } from "./executor";
import { HeartbeatService } from "./heartbeat";
import { logRetryPlan, DEFAULT_RETRY_POLICY } from "./retry";

const log = pino({ name: "worker" });

// Worker config from environment
const CONCURRENCY = parseInt(process.env.WORKER_CONCURRENCY ?? "5");
const QUEUES = (process.env.WORKER_QUEUES ?? "default").split(",").map((q) => q.trim());
const POLL_INTERVAL_MS = parseInt(process.env.WORKER_POLL_INTERVAL_MS ?? "1000");
const HEARTBEAT_INTERVAL_MS = parseInt(process.env.WORKER_HEARTBEAT_INTERVAL_MS ?? "5000");
const PROJECT_API_KEY = process.env.PROJECT_API_KEY ?? "";

async function main() {
  log.info({
    concurrency: CONCURRENCY,
    queues: QUEUES,
    pollInterval: POLL_INTERVAL_MS,
  }, "🔧 Worker starting...");

  logRetryPlan(DEFAULT_RETRY_POLICY, 5);

  // Register this worker with the API
  let workerId: string = "";
  let retries = 0;
  while (retries < 10) {
    try {
      const apiUrl = process.env.API_URL ?? "http://localhost:3001";
      const response = await fetch(`${apiUrl}/api/workers/register`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": PROJECT_API_KEY,
        },
        body: JSON.stringify({
          hostname: process.env.WORKER_NAME || `Worker-${Math.random().toString(36).substring(2, 6).toUpperCase()}`,
          pid: process.pid,
          concurrency: CONCURRENCY,
          queues: QUEUES,
          metadata: { version: "1.0.0", nodeVersion: process.version },
        }),
      });

      if (response.ok) {
        const worker = (await response.json()) as { id: string };
        workerId = worker.id;
        break;
      }
    } catch {
      // ignore
    }
    log.warn(`API not reachable, retrying in 1s... (${retries + 1}/10)`);
    await new Promise(r => setTimeout(r, 1000));
    retries++;
  }

  if (!workerId) {
    log.error("Failed to register worker with API after 10 retries, generating local UUID but heartbeats may fail DB constraints.");
    workerId = uuidv4();
  }

  log.info({ workerId }, "Worker registered");

  const executor = new Executor(workerId);
  const poller = new Poller(workerId, QUEUES, POLL_INTERVAL_MS);

  const heartbeat = new HeartbeatService(workerId, () => ({
    currentJobs: executor.activeCount,
    status: executor.activeCount === 0 ? "idle" : executor.activeCount >= CONCURRENCY ? "busy" : "idle",
  }));

  heartbeat.start(HEARTBEAT_INTERVAL_MS);

  // Start polling — claim and execute concurrently up to CONCURRENCY limit
  poller.start(
    async (job) => {
      const promise = executor.execute(job as any);
      executor.startTracking(job.id, promise);
    },
    () => executor.activeCount < CONCURRENCY
  );

  log.info(`🔧 Worker ${workerId} running — watching queues: [${QUEUES.join(", ")}]`);

  // ── Graceful shutdown ───────────────────────────────────────────────────────
  let shuttingDown = false;

  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;

    log.info({ signal }, "Graceful shutdown initiated...");

    // Stop accepting new jobs
    poller.stop();
    heartbeat.stop();

    // Wait for in-flight jobs
    log.info({ activeJobs: executor.activeCount }, "Draining in-flight jobs...");
    await executor.waitForAll();

    // Deregister worker
    try {
      const apiUrl = process.env.API_URL ?? "http://localhost:3001";
      await fetch(`${apiUrl}/api/workers/${workerId}/deregister`, {
        method: "POST",
        headers: { "x-api-key": PROJECT_API_KEY },
      });
    } catch {
      // Best effort
    }

    log.info("Worker shutdown complete");
    process.exit(0);
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch((err) => {
  log.error({ err }, "Worker startup failed");
  process.exit(1);
});
