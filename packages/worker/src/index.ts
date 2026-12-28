import pino from "pino";
import { createDb, loadEnv } from "@job-scheduler/shared/db";
import { loadConfig } from "./config";
import { Executor } from "./executor";
import { createHandlers } from "./handlers";
import { Heartbeat } from "./heartbeat";
import { Poller } from "./poller";
import { register } from "./register";

const log = pino({
  name: "worker",
  level: process.env.LOG_LEVEL ?? "info",
  transport:
    process.env.NODE_ENV === "production"
      ? undefined
      : { target: "pino-pretty", options: { ignore: "pid,hostname,name", translateTime: "HH:MM:ss" } },
});

async function main(): Promise<void> {
  loadEnv();
  const config = loadConfig(process.argv.slice(2));
  const handlers = createHandlers({ allowPrivateTargets: config.allowPrivateTargets });

  // Without a registration there is no project to work for, so failing here is
  // fatal. The heartbeat and recovery would not work either.
  const { id: workerId, projectId, projectQueues } = await register(config, handlers.names, log);
  const missing = (config.queues ?? []).filter((q) => !projectQueues.includes(q));
  if (missing.length > 0) {
    log.warn(`Not in this project: ${missing.join(", ")}. Its queues are: ${projectQueues.join(", ")}`);
  }

  const { db, close } = createDb(config.databaseUrl, { max: Math.min(config.concurrency + 3, 20) });
  const executor = new Executor({ db, workerId, projectId, handlers, log });
  const heartbeat = new Heartbeat({
    db,
    workerId,
    executor,
    concurrency: config.concurrency,
    staleTimeoutMs: config.staleTimeoutMs,
    log,
  });
  const poller = new Poller({
    db,
    workerId,
    projectId,
    queueNames: config.queues,
    executor,
    concurrency: config.concurrency,
    intervalMs: config.pollIntervalMs,
    log,
  });

  heartbeat.start(config.heartbeatIntervalMs);
  poller.start();
  log.info(
    { workerId, concurrency: config.concurrency },
    `Worker "${config.name}" is watching ${config.queues ? config.queues.join(", ") : "all queues"}`
  );

  let stopping = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (stopping) return;
    stopping = true;
    log.info({ signal, activeJobs: executor.activeCount }, "Finishing active jobs");
    heartbeat.draining = true;
    await poller.stop();
    const timeout = new Promise<void>((resolve) => setTimeout(resolve, config.shutdownTimeoutMs));
    await Promise.race([executor.waitForAll(), timeout]);
    heartbeat.stop();

    // Anything still running goes back to the queue. If this call fails, the
    // API recovers those jobs once the heartbeat is stale.
    await fetch(`${config.apiUrl}/api/workers/${workerId}/deregister`, {
      method: "POST",
      headers: { "x-api-key": config.apiKey },
      signal: AbortSignal.timeout(5000),
    }).catch((err) => log.warn({ err }, "Could not deregister"));
    await close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err: Error) => {
  log.fatal(err.message);
  // Let the log transport flush before exiting.
  setTimeout(() => process.exit(1), 200);
});
