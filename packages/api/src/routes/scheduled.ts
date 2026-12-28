import type { FastifyInstance } from "fastify";
import { asc, eq } from "drizzle-orm";
import { z } from "zod/v4";
import type { ScheduleSummary } from "@job-scheduler/shared";
import { queues, scheduledJobs } from "@job-scheduler/shared/db";
import type { Deps } from "../deps";
import { notFound } from "../errors";
import { requireAccess } from "../middleware/access";
import { parseSchedule } from "../services/cron";

// No defaults here: this schema is also used for partial updates, where a
// default would overwrite a field the caller did not send.
const scheduleFields = z.object({
  name: z.string().min(1).max(200),
  cronExpression: z.string().min(1).max(100),
  timezone: z.string().min(1).max(100).optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
  maxAttempts: z.number().int().min(1).max(20).optional(),
  enabled: z.boolean().optional(),
});

type ProjectParams = { Params: { projectId: string } };
type QueueParams = { Params: { queueId: string } };
type ScheduleParams = { Params: { scheduleId: string } };

export function scheduledRoutes({ db }: Deps) {
  return async (app: FastifyInstance): Promise<void> => {
    const find = async (id: string) => {
      const [schedule] = await db.select().from(scheduledJobs).where(eq(scheduledJobs.id, id));
      if (!schedule) throw notFound("Schedule");
      return schedule;
    };

    app.get<ProjectParams>(
      "/projects/:projectId/scheduled",
      { preHandler: requireAccess(db, "project", "viewer") },
      async (request): Promise<ScheduleSummary[]> => {
        const rows = await db
          .select({ schedule: scheduledJobs, queueName: queues.name })
          .from(scheduledJobs)
          .innerJoin(queues, eq(scheduledJobs.queueId, queues.id))
          .where(eq(queues.projectId, request.params.projectId))
          .orderBy(asc(scheduledJobs.name));
        return rows.map((r) => ({ ...r.schedule, queueName: r.queueName }));
      }
    );

    app.post<QueueParams>(
      "/queues/:queueId/scheduled",
      { preHandler: requireAccess(db, "queue", "member") },
      async (request, reply) => {
        const body = scheduleFields.parse(request.body);
        const timezone = body.timezone ?? "UTC";
        const nextRunAt = parseSchedule(body.cronExpression, timezone);
        const [schedule] = await db
          .insert(scheduledJobs)
          .values({ ...body, timezone, nextRunAt, queueId: request.params.queueId })
          .returning();
        return reply.code(201).send(schedule);
      }
    );

    app.put<ScheduleParams>(
      "/scheduled/:scheduleId",
      { preHandler: requireAccess(db, "schedule", "member") },
      async (request) => {
        const body = scheduleFields.partial().parse(request.body);
        const current = await find(request.params.scheduleId);
        const nextRunAt = parseSchedule(body.cronExpression ?? current.cronExpression, body.timezone ?? current.timezone);
        const [updated] = await db
          .update(scheduledJobs)
          .set({ ...body, nextRunAt, updatedAt: new Date() })
          .where(eq(scheduledJobs.id, current.id))
          .returning();
        return updated;
      }
    );

    /** Enabling computes a fresh next run, so runs missed while disabled do not fire. */
    app.post<ScheduleParams>(
      "/scheduled/:scheduleId/toggle",
      { preHandler: requireAccess(db, "schedule", "member") },
      async (request) => {
        const current = await find(request.params.scheduleId);
        const [updated] = await db
          .update(scheduledJobs)
          .set({
            enabled: !current.enabled,
            nextRunAt: parseSchedule(current.cronExpression, current.timezone),
            updatedAt: new Date(),
          })
          .where(eq(scheduledJobs.id, current.id))
          .returning();
        return updated;
      }
    );

    app.delete<ScheduleParams>(
      "/scheduled/:scheduleId",
      { preHandler: requireAccess(db, "schedule", "member") },
      async (request, reply) => {
        await db.delete(scheduledJobs).where(eq(scheduledJobs.id, request.params.scheduleId));
        return reply.code(204).send();
      }
    );
  };
}
