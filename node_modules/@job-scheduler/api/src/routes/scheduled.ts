// @ts-nocheck
import { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { db } from "../db";
import { scheduledJobs, queues } from "../db/schema";
import { eq, and } from "drizzle-orm";
import { authenticate } from "../middleware/auth";
import cron from "node-cron";

const createScheduleSchema = z.object({
  name: z.string().min(1).max(200),
  cronExpression: z.string().refine((e) => cron.validate(e), { message: "Invalid cron expression" }),
  payload: z.record(z.unknown()).default({}),
  timezone: z.string().default("UTC"),
  maxAttempts: z.number().int().min(1).max(20).default(3),
  enabled: z.boolean().default(true),
});

function getNextRunTime(expression: string): Date {
  // Simple approximation — scheduler calculates exact next run
  return new Date(Date.now() + 60000);
}

export async function scheduledRoutes(app: FastifyInstance) {
  // GET /api/queues/:queueId/scheduled
  app.get("/queues/:queueId/scheduled", { preHandler: authenticate }, async (
    request: FastifyRequest<{ Params: { queueId: string } }>,
    reply
  ) => {
    const schedules = await db
      .select()
      .from(scheduledJobs)
      .where(eq(scheduledJobs.queueId, request.params.queueId));
    return schedules;
  });

  // POST /api/queues/:queueId/scheduled
  app.post("/queues/:queueId/scheduled", { preHandler: authenticate }, async (
    request: FastifyRequest<{ Params: { queueId: string } }>,
    reply
  ) => {
    const body = createScheduleSchema.parse(request.body);
    const { queueId } = request.params;

    const [queue] = await db.select().from(queues).where(eq(queues.id, queueId)).limit(1);
    if (!queue) return reply.code(404).send({ error: "Queue not found" });

    const [schedule] = await db
      .insert(scheduledJobs)
      .values({
        queueId,
        name: body.name,
        cronExpression: body.cronExpression,
        payload: body.payload as any,
        timezone: body.timezone,
        maxAttempts: body.maxAttempts,
        enabled: body.enabled,
        nextRunAt: getNextRunTime(body.cronExpression),
      })
      .returning();

    return reply.code(201).send(schedule);
  });

  // PUT /api/scheduled/:id
  app.put("/scheduled/:id", { preHandler: authenticate }, async (
    request: FastifyRequest<{ Params: { id: string } }>,
    reply
  ) => {
    const body = createScheduleSchema.partial().parse(request.body);
    const [updated] = await db
      .update(scheduledJobs)
      .set({ ...body, payload: body.payload as any, updatedAt: new Date() })
      .where(eq(scheduledJobs.id, request.params.id))
      .returning();
    if (!updated) return reply.code(404).send({ error: "Not Found" });
    return updated;
  });

  // DELETE /api/scheduled/:id
  app.delete("/scheduled/:id", { preHandler: authenticate }, async (
    request: FastifyRequest<{ Params: { id: string } }>,
    reply
  ) => {
    await db.delete(scheduledJobs).where(eq(scheduledJobs.id, request.params.id));
    return reply.code(204).send();
  });

  // POST /api/scheduled/:id/toggle
  app.post("/scheduled/:id/toggle", { preHandler: authenticate }, async (
    request: FastifyRequest<{ Params: { id: string } }>,
    reply
  ) => {
    const [schedule] = await db.select({ enabled: scheduledJobs.enabled }).from(scheduledJobs).where(eq(scheduledJobs.id, request.params.id)).limit(1);
    if (!schedule) return reply.code(404).send({ error: "Not Found" });

    const [updated] = await db
      .update(scheduledJobs)
      .set({ enabled: !schedule.enabled, updatedAt: new Date() })
      .where(eq(scheduledJobs.id, request.params.id))
      .returning();

    return updated;
  });
}
