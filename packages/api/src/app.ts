import fastifyCors from "@fastify/cors";
import fastifyHelmet from "@fastify/helmet";
import fastifyJwt from "@fastify/jwt";
import fastifyRateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyInstance, type FastifyServerOptions } from "fastify";
import type { Db } from "@job-scheduler/shared/db";
import { DiagnosisService } from "./agent/service";
import type { AgentLimits } from "./agent/loop";
import type { ChatModel } from "./agent/model";
import type { Deps } from "./deps";
import { HttpError } from "./errors";
import { errorHandler } from "./middleware/errorHandler";
import { authRoutes } from "./routes/auth";
import { dlqRoutes } from "./routes/dlq";
import { jobsRoutes } from "./routes/jobs";
import { metricsRoutes } from "./routes/metrics";
import { orgsRoutes } from "./routes/orgs";
import { queuesRoutes } from "./routes/queues";
import { scheduledRoutes } from "./routes/scheduled";
import { workersRoutes } from "./routes/workers";

export interface AppOptions {
  db: Db;
  model: ChatModel | null;
  modelName: string;
  jwtSecret: string;
  jwtExpiresIn?: string;
  corsOrigins?: string[];
  rateLimitPerMinute?: number;
  staleTimeoutMs?: number;
  agentLimits?: Partial<AgentLimits>;
  logger?: FastifyServerOptions["logger"];
}

export interface App {
  app: FastifyInstance;
  diagnosis: DiagnosisService;
  /** Every registered route. The access tests use it to make sure none is missed. */
  routes: { method: string; url: string }[];
}

/** Builds the API without starting it, so tests can use it directly. */
export async function buildApp(options: AppOptions): Promise<App> {
  // Request logs are off: with a dashboard open they drown everything else.
  const app = Fastify({ logger: options.logger ?? false, disableRequestLogging: true });
  const routes: App["routes"] = [];
  app.addHook("onRoute", (route) => {
    for (const method of [route.method].flat()) if (method !== "HEAD") routes.push({ method, url: route.url });
  });
  app.decorateRequest("apiKeyProject", null);
  app.setErrorHandler(errorHandler);
  app.setNotFoundHandler(() => {
    throw new HttpError(404, "not_found", "This route does not exist");
  });

  await app.register(fastifyHelmet);
  await app.register(fastifyCors, {
    origin: options.corsOrigins ?? false,
    methods: ["GET", "POST", "PUT", "DELETE"],
  });
  await app.register(fastifyRateLimit, { max: options.rateLimitPerMinute ?? 1200, timeWindow: "1 minute" });
  await app.register(fastifyJwt, {
    secret: options.jwtSecret,
    sign: { expiresIn: options.jwtExpiresIn ?? "7d" },
  });

  const diagnosis = new DiagnosisService(options.db, options.model, options.modelName, app.log, options.agentLimits);
  const deps: Deps = { db: options.db, diagnosis, staleTimeoutMs: options.staleTimeoutMs ?? 30_000 };
  await app.register(authRoutes(deps), { prefix: "/api/auth" });
  for (const group of [
    orgsRoutes,
    queuesRoutes,
    jobsRoutes,
    workersRoutes,
    dlqRoutes,
    scheduledRoutes,
    metricsRoutes,
  ]) {
    await app.register(group(deps), { prefix: "/api" });
  }
  app.get("/health", async () => ({ status: "ok" }));

  return { app, diagnosis, routes };
}
