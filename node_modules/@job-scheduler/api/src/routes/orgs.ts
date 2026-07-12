// @ts-nocheck
import { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { z } from "zod";
import { db } from "../db";
import { organizations, orgMembers, users, projects } from "../db/schema";
import { eq, and } from "drizzle-orm";
import { authenticate } from "../middleware/auth";
import { v4 as uuidv4 } from "uuid";
import crypto from "crypto";

const createOrgSchema = z.object({
  name: z.string().min(2).max(100),
  slug: z.string().min(2).max(50).regex(/^[a-z0-9-]+$/),
});

const createProjectSchema = z.object({
  name: z.string().min(2).max(100),
  slug: z.string().min(2).max(50).regex(/^[a-z0-9-]+$/),
  description: z.string().max(500).optional(),
});

export async function orgsRoutes(app: FastifyInstance) {
  // GET /api/orgs — list user's orgs
  app.get("/", { preHandler: authenticate }, async (request, reply) => {
    const memberships = await db
      .select({ org: organizations, role: orgMembers.role })
      .from(orgMembers)
      .innerJoin(organizations, eq(orgMembers.orgId, organizations.id))
      .where(eq(orgMembers.userId, request.user.id));

    return memberships.map((m) => ({ ...m.org, role: m.role }));
  });

  // POST /api/orgs — create org
  app.post("/", { preHandler: authenticate }, async (request, reply) => {
    const body = createOrgSchema.parse(request.body);

    const existing = await db.select().from(organizations).where(eq(organizations.slug, body.slug)).limit(1);
    if (existing.length) return reply.code(409).send({ error: "Slug already taken" });

    const [org] = await db.insert(organizations).values(body).returning();
    await db.insert(orgMembers).values({ orgId: org.id, userId: request.user.id, role: "owner" });

    return reply.code(201).send(org);
  });

  // GET /api/orgs/:orgId — get org
  app.get("/:orgId", { preHandler: authenticate }, async (request: FastifyRequest<{ Params: { orgId: string } }>, reply) => {
    const { orgId } = request.params;
    const [org] = await db.select().from(organizations).where(eq(organizations.id, orgId)).limit(1);
    if (!org) return reply.code(404).send({ error: "Not Found" });
    return org;
  });

  // GET /api/orgs/:orgId/members
  app.get("/:orgId/members", { preHandler: authenticate }, async (request: FastifyRequest<{ Params: { orgId: string } }>, reply) => {
    const members = await db
      .select({ user: { id: users.id, email: users.email, name: users.name }, role: orgMembers.role, joinedAt: orgMembers.joinedAt })
      .from(orgMembers)
      .innerJoin(users, eq(orgMembers.userId, users.id))
      .where(eq(orgMembers.orgId, request.params.orgId));
    return members;
  });

  // POST /api/orgs/:orgId/members — invite member
  app.post("/:orgId/members", { preHandler: authenticate }, async (request: FastifyRequest<{ Params: { orgId: string } }>, reply) => {
    const body = z.object({ email: z.string().email(), role: z.enum(["admin", "member", "viewer"]) }).parse(request.body);
    const [user] = await db.select().from(users).where(eq(users.email, body.email)).limit(1);
    if (!user) return reply.code(404).send({ error: "User not found" });

    await db.insert(orgMembers).values({ orgId: request.params.orgId, userId: user.id, role: body.role }).onConflictDoUpdate({
      target: [orgMembers.orgId, orgMembers.userId],
      set: { role: body.role },
    });
    return reply.code(201).send({ message: "Member added" });
  });

  // GET /api/orgs/:orgId/projects
  app.get("/:orgId/projects", { preHandler: authenticate }, async (request: FastifyRequest<{ Params: { orgId: string } }>, reply) => {
    const orgProjects = await db
      .select({ id: projects.id, name: projects.name, slug: projects.slug, description: projects.description, createdAt: projects.createdAt })
      .from(projects)
      .where(eq(projects.orgId, request.params.orgId));
    return orgProjects;
  });

  // POST /api/orgs/:orgId/projects — create project
  app.post("/:orgId/projects", { preHandler: authenticate }, async (request: FastifyRequest<{ Params: { orgId: string } }>, reply) => {
    const body = createProjectSchema.parse(request.body);
    const apiKey = `sk_${crypto.randomBytes(32).toString("hex")}`;

    const [project] = await db
      .insert(projects)
      .values({ ...body, orgId: request.params.orgId, apiKey })
      .returning({ id: projects.id, name: projects.name, slug: projects.slug, description: projects.description, createdAt: projects.createdAt });

    return reply.code(201).send(project);
  });

  // POST /api/projects/:projectId/api-key — regenerate
  app.post("/projects/:projectId/api-key", { preHandler: authenticate }, async (request: FastifyRequest<{ Params: { projectId: string } }>, reply) => {
    const apiKey = `sk_${crypto.randomBytes(32).toString("hex")}`;
    await db.update(projects).set({ apiKey }).where(eq(projects.id, request.params.projectId));
    return { apiKey };
  });
}
