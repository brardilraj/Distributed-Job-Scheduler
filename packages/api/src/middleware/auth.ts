import { FastifyRequest, FastifyReply } from "fastify";
import { db } from "../db";
import { projects, orgMembers } from "../db/schema";
import { eq } from "drizzle-orm";

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  globalRole: string;
}

declare module "@fastify/jwt" {
  interface FastifyJWT {
    payload: AuthUser;
    user: AuthUser;
  }
}

// Verify Bearer JWT token
export async function authenticate(request: FastifyRequest, reply: FastifyReply) {
  try {
    await request.jwtVerify();
  } catch (err) {
    reply.code(401).send({ error: "Unauthorized", message: "Invalid or expired token" });
  }
}

// Verify project API key (for worker/service auth)
export async function authenticateApiKey(request: FastifyRequest, reply: FastifyReply) {
  const apiKey = request.headers["x-api-key"] as string;
  if (!apiKey) {
    return reply.code(401).send({ error: "Unauthorized", message: "Missing x-api-key header" });
  }

  const [project] = await db
    .select()
    .from(projects)
    .where(eq(projects.apiKey, apiKey))
    .limit(1);

  if (!project) {
    return reply.code(401).send({ error: "Unauthorized", message: "Invalid API key" });
  }

  (request as any).project = project;
}

// Optional auth — allows both JWT and API key
export async function authenticateOptional(request: FastifyRequest, reply: FastifyReply) {
  const apiKey = request.headers["x-api-key"] as string;
  if (apiKey) {
    return authenticateApiKey(request, reply);
  }
  return authenticate(request, reply);
}
