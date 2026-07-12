import { FastifyRequest, FastifyReply } from "fastify";
import { db } from "../db";
import { orgMembers } from "../db/schema";
import { and, eq } from "drizzle-orm";

type OrgRole = "owner" | "admin" | "member" | "viewer";

const ROLE_HIERARCHY: Record<OrgRole, number> = {
  owner: 4,
  admin: 3,
  member: 2,
  viewer: 1,
};

export function requireOrgRole(minRole: OrgRole) {
  return async (request: FastifyRequest<{ Params: { orgId?: string } }>, reply: FastifyReply) => {
    const userId = request.user.id;
    const orgId = (request.params as any).orgId || (request as any).orgId;

    if (!orgId) {
      return reply.code(400).send({ error: "Bad Request", message: "orgId required" });
    }

    // Global admins bypass
    if (request.user.globalRole === "admin") return;

    const [membership] = await db
      .select()
      .from(orgMembers)
      .where(and(eq(orgMembers.orgId, orgId), eq(orgMembers.userId, userId)))
      .limit(1);

    if (!membership) {
      return reply.code(403).send({ error: "Forbidden", message: "Not a member of this organization" });
    }

    const userLevel = ROLE_HIERARCHY[membership.role as OrgRole] ?? 0;
    const requiredLevel = ROLE_HIERARCHY[minRole];

    if (userLevel < requiredLevel) {
      return reply.code(403).send({
        error: "Forbidden",
        message: `Requires '${minRole}' role or higher`,
      });
    }
  };
}

export function requireGlobalAdmin(request: FastifyRequest, reply: FastifyReply) {
  if (request.user.globalRole !== "admin") {
    return reply.code(403).send({ error: "Forbidden", message: "Admin access required" });
  }
}
