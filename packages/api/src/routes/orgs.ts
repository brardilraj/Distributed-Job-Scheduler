import type { FastifyInstance } from "fastify";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod/v4";
import type { OrgMember, OrgSummary, ProjectSummary } from "@job-scheduler/shared";
import { apiKeyColumns, generateApiKey, organizations, orgMembers, projects, users } from "@job-scheduler/shared/db";
import type { Deps } from "../deps";
import { HttpError, conflict, notFound } from "../errors";
import { requireAccess } from "../middleware/access";
import { authenticate } from "../middleware/auth";

const slug = z.string().min(2).max(50).regex(/^[a-z0-9-]+$/, "use lower case letters, digits and hyphens");
const orgBody = z.object({ name: z.string().trim().min(2).max(100), slug });
const projectBody = orgBody.extend({ description: z.string().max(500).optional() });
const memberBody = z.object({
  email: z.string().trim().toLowerCase().email(),
  role: z.enum(["admin", "member", "viewer"]),
});

const projectColumns = {
  id: projects.id,
  name: projects.name,
  slug: projects.slug,
  description: projects.description,
  apiKeyPrefix: projects.apiKeyPrefix,
  createdAt: projects.createdAt,
};

type OrgParams = { Params: { orgId: string } };
type ProjectParams = { Params: { projectId: string } };

export function orgsRoutes({ db }: Deps) {
  return async (app: FastifyInstance): Promise<void> => {
    app.get("/orgs", { preHandler: authenticate }, async (request): Promise<OrgSummary[]> =>
      db
        .select({ id: organizations.id, name: organizations.name, slug: organizations.slug, role: orgMembers.role })
        .from(orgMembers)
        .innerJoin(organizations, eq(orgMembers.orgId, organizations.id))
        .where(eq(orgMembers.userId, request.user.id))
        .orderBy(asc(orgMembers.joinedAt))
    );

    app.post("/orgs", { preHandler: authenticate }, async (request, reply) => {
      const body = orgBody.parse(request.body);
      const org = await db.transaction(async (tx) => {
        const [created] = await tx.insert(organizations).values(body).onConflictDoNothing().returning();
        if (!created) throw conflict("This slug is taken");
        await tx.insert(orgMembers).values({ orgId: created.id, userId: request.user.id, role: "owner" });
        return created;
      });
      return reply.code(201).send(org);
    });

    app.get<OrgParams>("/orgs/:orgId", { preHandler: requireAccess(db, "org", "viewer") }, async (request) => {
      const [org] = await db.select().from(organizations).where(eq(organizations.id, request.params.orgId));
      if (!org) throw notFound("Organisation");
      return org;
    });

    app.get<OrgParams>(
      "/orgs/:orgId/members",
      { preHandler: requireAccess(db, "org", "viewer") },
      async (request): Promise<OrgMember[]> =>
        db
          .select({
            user: { id: users.id, email: users.email, name: users.name },
            role: orgMembers.role,
            joinedAt: orgMembers.joinedAt,
          })
          .from(orgMembers)
          .innerJoin(users, eq(orgMembers.userId, users.id))
          .where(eq(orgMembers.orgId, request.params.orgId))
          .orderBy(asc(orgMembers.joinedAt))
    );

    /** Adds a member, or changes the role of an existing one. */
    app.post<OrgParams>(
      "/orgs/:orgId/members",
      { preHandler: requireAccess(db, "org", "admin") },
      async (request, reply) => {
        const body = memberBody.parse(request.body);
        const { orgId } = request.params;
        const [user] = await db.select({ id: users.id }).from(users).where(eq(users.email, body.email));
        if (!user) throw notFound("User");

        const [current] = await db
          .select({ role: orgMembers.role })
          .from(orgMembers)
          .where(and(eq(orgMembers.orgId, orgId), eq(orgMembers.userId, user.id)));
        if (current?.role === "owner") {
          throw new HttpError(403, "forbidden", "The owner's role cannot be changed");
        }
        await db
          .insert(orgMembers)
          .values({ orgId, userId: user.id, role: body.role })
          .onConflictDoUpdate({ target: [orgMembers.orgId, orgMembers.userId], set: { role: body.role } });
        return reply.code(201).send({ message: "Member saved" });
      }
    );

    app.get<OrgParams>(
      "/orgs/:orgId/projects",
      { preHandler: requireAccess(db, "org", "viewer") },
      async (request): Promise<ProjectSummary[]> =>
        db
          .select(projectColumns)
          .from(projects)
          .where(eq(projects.orgId, request.params.orgId))
          .orderBy(asc(projects.createdAt))
    );

    app.post<OrgParams>(
      "/orgs/:orgId/projects",
      { preHandler: requireAccess(db, "org", "admin") },
      async (request, reply) => {
        const body = projectBody.parse(request.body);
        const apiKey = generateApiKey();
        const [project] = await db
          .insert(projects)
          .values({ ...body, orgId: request.params.orgId, ...apiKeyColumns(apiKey) })
          .returning(projectColumns);
        return reply.code(201).send({ ...project, apiKey });
      }
    );

    /** Replaces the key and returns the new one. This is the only time it is shown. */
    app.post<ProjectParams>(
      "/projects/:projectId/api-key",
      { preHandler: requireAccess(db, "project", "admin") },
      async (request) => {
        const apiKey = generateApiKey();
        await db
          .update(projects)
          .set({ ...apiKeyColumns(apiKey), updatedAt: new Date() })
          .where(eq(projects.id, request.params.projectId));
        return { apiKey };
      }
    );
  };
}
