import type { FastifyInstance } from "fastify";
import type { Metrics, Overview } from "@job-scheduler/shared";
import type { Deps } from "../deps";
import { requireAccess } from "../middleware/access";
import { getMetrics, getOverview } from "../services/stats";
import { windowQuery } from "./query";

type ProjectParams = { Params: { projectId: string } };

export function metricsRoutes({ db, staleTimeoutMs }: Deps) {
  return async (app: FastifyInstance): Promise<void> => {
    app.get<ProjectParams>(
      "/projects/:projectId/overview",
      { preHandler: requireAccess(db, "project", "viewer") },
      async (request): Promise<Overview> => {
        const { window } = windowQuery.parse(request.query);
        return getOverview(db, request.params.projectId, window, staleTimeoutMs);
      }
    );

    app.get<ProjectParams>(
      "/projects/:projectId/metrics",
      { preHandler: requireAccess(db, "project", "viewer") },
      async (request): Promise<Metrics> => {
        const { window } = windowQuery.parse(request.query);
        return getMetrics(db, request.params.projectId, window);
      }
    );
  };
}
