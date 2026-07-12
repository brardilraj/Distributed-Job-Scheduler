// @ts-nocheck
import Fastify from "fastify";
import fastifyJwt from "@fastify/jwt";
import fastifyCors from "@fastify/cors";
import fastifyHelmet from "@fastify/helmet";
import fastifyRateLimit from "@fastify/rate-limit";
import dotenv from "dotenv";
import path from "path";

// Load env from root
dotenv.config({ path: path.resolve(__dirname, "../../../.env") });

import { errorHandler } from "./middleware/errorHandler";
import { authRoutes } from "./routes/auth";
import { orgsRoutes } from "./routes/orgs";
import { queuesRoutes } from "./routes/queues";
import { jobsRoutes } from "./routes/jobs";
import { workersRoutes } from "./routes/workers";
import { dlqRoutes } from "./routes/dlq";
import { scheduledRoutes } from "./routes/scheduled";
import { metricsRoutes } from "./routes/metrics";
import { schedulerService } from "./services/schedulerService";
import { wsManager } from "./websocket/wsManager";

const app = Fastify({
  logger: {
    transport:
      process.env.NODE_ENV !== "production"
        ? { target: "pino-pretty", options: { colorize: true } }
        : undefined,
  },
});

async function bootstrap() {
  // ── Security plugins ──────────────────────────────────────────────────────
  await app.register(fastifyHelmet, {
    contentSecurityPolicy: false, // Relaxed for API
  });

  await app.register(fastifyCors, {
    origin: process.env.CORS_ORIGIN ?? ["http://localhost:5173", "http://localhost:3000"],
    credentials: true,
    methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
  });

  // ── Rate limiting ──────────────────────────────────────────────────────────
  await app.register(fastifyRateLimit, {
    max: 200,
    timeWindow: "1 minute",
    skipOnError: false,
    keyGenerator: (request) =>
      (request.headers["x-api-key"] as string) || request.ip,
    errorResponseBuilder: (_, context) => ({
      error: "Too Many Requests",
      message: `Rate limit exceeded. Try again in ${context.after}`,
      retryAfter: context.after,
    }),
  });

  // ── Authentication ────────────────────────────────────────────────────────
  await app.register(fastifyJwt, {
    secret: process.env.JWT_SECRET!,
  });

  // ── Global error handler ──────────────────────────────────────────────────
  app.setErrorHandler(errorHandler);

  // ── Routes ───────────────────────────────────────────────────────────────
  await app.register(authRoutes, { prefix: "/api/auth" });
  await app.register(orgsRoutes, { prefix: "/api/orgs" });
  await app.register(queuesRoutes, { prefix: "/api" });
  await app.register(jobsRoutes, { prefix: "/api" });
  await app.register(workersRoutes, { prefix: "/api" });
  await app.register(dlqRoutes, { prefix: "/api" });
  await app.register(scheduledRoutes, { prefix: "/api" });
  await app.register(metricsRoutes, { prefix: "/api" });

  // ── Health check ──────────────────────────────────────────────────────────
  app.get("/health", async () => ({
    status: "ok",
    timestamp: new Date(),
    version: "1.0.0",
    uptime: process.uptime(),
  }));

  // ── WebSocket server ──────────────────────────────────────────────────────
  const wsPort = parseInt(process.env.WS_PORT ?? "3002");
  wsManager.initialize(wsPort);

  // ── Background scheduler ──────────────────────────────────────────────────
  await schedulerService.start();

  // ── Start HTTP server ─────────────────────────────────────────────────────
  const port = parseInt(process.env.API_PORT ?? "3001");
  const host = process.env.API_HOST ?? "0.0.0.0";

  await app.listen({ port, host });
  app.log.info(`🚀 API Server running at http://${host}:${port}`);
  app.log.info(`📡 WebSocket Server running at ws://${host}:${wsPort}`);

  // ── Graceful shutdown ─────────────────────────────────────────────────────
  const shutdown = async (signal: string) => {
    app.log.info({ signal }, "Shutting down...");
    wsManager.close();
    await app.close();
    process.exit(0);
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

bootstrap().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
