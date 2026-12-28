import type { FastifyRequest } from "fastify";
import { and, eq, sql, type SQL } from "drizzle-orm";
import { ORG_ROLES, type OrgRole } from "@job-scheduler/shared";
import { orgMembers, projects, type Db } from "@job-scheduler/shared/db";
import { HttpError, notFound } from "../errors";
import { authenticate } from "./auth";

export interface Access {
  orgId: string;
  /** Empty for organisation routes, which are not about one project. */
  projectId: string;
  role: OrgRole;
}

declare module "fastify" {
  interface FastifyRequest {
    access: Access;
  }
}

/** How to get from a resource ID to the project that owns it. */
const OWNING_PROJECT = {
  project: (id: string) => sql`SELECT ${id}::uuid`,
  queue: (id: string) => sql`SELECT project_id FROM queues WHERE id = ${id}`,
  job: (id: string) => sql`SELECT q.project_id FROM jobs j JOIN queues q ON q.id = j.queue_id WHERE j.id = ${id}`,
  batch: (id: string) => sql`SELECT q.project_id FROM batch_jobs b JOIN queues q ON q.id = b.queue_id WHERE b.id = ${id}`,
  schedule: (id: string) =>
    sql`SELECT q.project_id FROM scheduled_jobs s JOIN queues q ON q.id = s.queue_id WHERE s.id = ${id}`,
  dlq: (id: string) =>
    sql`SELECT q.project_id FROM dead_letter_queue d JOIN queues q ON q.id = d.queue_id WHERE d.id = ${id}`,
  worker: (id: string) => sql`SELECT project_id FROM workers WHERE id = ${id}`,
  run: (id: string) => sql`SELECT project_id FROM diagnosis_runs WHERE id = ${id}`,
} satisfies Record<string, (id: string) => SQL>;

export type Resource = keyof typeof OWNING_PROJECT | "org";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const hasRole = (role: OrgRole, minimum: OrgRole): boolean =>
  ORG_ROLES.indexOf(role) >= ORG_ROLES.indexOf(minimum);

/** The user's role in the organisation that owns a resource, or null. */
export async function findAccess(db: Db, userId: string, resource: Resource, id: string): Promise<Access | null> {
  if (!UUID.test(id)) return null;
  if (resource === "org") {
    const [row] = await db
      .select({ orgId: orgMembers.orgId, role: orgMembers.role })
      .from(orgMembers)
      .where(and(eq(orgMembers.orgId, id), eq(orgMembers.userId, userId)));
    return row ? { ...row, projectId: "" } : null;
  }
  const [row] = await db
    .select({ orgId: projects.orgId, projectId: projects.id, role: orgMembers.role })
    .from(projects)
    .innerJoin(orgMembers, and(eq(orgMembers.orgId, projects.orgId), eq(orgMembers.userId, userId)))
    .where(eq(projects.id, sql`(${OWNING_PROJECT[resource](id)})`));
  return row ?? null;
}

/**
 * Every route that takes a resource ID uses this one guard. It reads the ID
 * from the `:<resource>Id` parameter, finds the owning organisation and checks
 * the caller's role there.
 *
 * Someone from outside the organisation gets 404 rather than 403, so the API
 * does not confirm that the ID exists.
 */
export function requireAccess(db: Db, resource: Resource, minimum: OrgRole) {
  return async (request: FastifyRequest): Promise<void> => {
    await authenticate(request);
    const id = (request.params as Record<string, string | undefined>)[`${resource}Id`];
    if (id === undefined) throw new Error(`Route is missing the :${resource}Id parameter`);

    const access = await findAccess(db, request.user.id, resource, id);
    if (!access) throw notFound();
    if (!hasRole(access.role, minimum)) {
      throw new HttpError(403, "forbidden", `This needs the ${minimum} role. Yours is ${access.role}.`);
    }
    request.access = access;
  };
}
