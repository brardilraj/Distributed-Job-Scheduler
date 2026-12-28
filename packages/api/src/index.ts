import { createDb, loadEnv } from "@job-scheduler/shared/db";
import { GeminiModel } from "./agent/gemini";
import type { TokenUser } from "./middleware/auth";
import { buildApp } from "./app";
import { loadConfig } from "./config";
import { startLiveUpdates } from "./realtime/liveUpdates";
import { startMaintenance } from "./services/maintenance";

async function main(): Promise<void> {
  loadEnv();
  const config = loadConfig();
  const { db, client, close } = createDb(config.databaseUrl, { max: 20 });
  const { app, diagnosis } = await buildApp({
    db,
    model: config.geminiApiKey ? new GeminiModel(config.geminiApiKey, config.geminiModel) : null,
    modelName: config.geminiModel,
    jwtSecret: config.jwtSecret,
    jwtExpiresIn: config.jwtExpiresIn,
    corsOrigins: config.corsOrigins,
    rateLimitPerMinute: config.rateLimitPerMinute,
    staleTimeoutMs: config.staleTimeoutMs,
    logger: {
      level: process.env.LOG_LEVEL ?? "info",
      transport:
        process.env.NODE_ENV === "production"
          ? undefined
          : { target: "pino-pretty", options: { ignore: "pid,hostname", translateTime: "HH:MM:ss" } },
    },
  });
  const stopLiveUpdates = await startLiveUpdates({
    server: app.server,
    client,
    db,
    verifyToken: (token) => app.jwt.verify<TokenUser & { exp?: number }>(token),
    log: app.log,
  });
  const stopMaintenance = startMaintenance(db, diagnosis, config.staleTimeoutMs, app.log);

  await app.listen({ port: config.port, host: config.host });
  if (!config.geminiApiKey) app.log.info("GEMINI_API_KEY is not set, so AI diagnosis is off. Everything else works.");

  let stopping = false;
  const shutdown = async (): Promise<void> => {
    if (stopping) return;
    stopping = true;
    stopMaintenance();
    await stopLiveUpdates();
    await app.close();
    await close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

main().catch((err: Error) => {
  console.error(`The API could not start: ${err.message}`);
  process.exit(1);
});
