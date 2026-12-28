import type { FastifyReply, FastifyRequest } from "fastify";
import { eq } from "drizzle-orm";
import { hashApiKey, projects, type Db, type Project } from "@job-scheduler/shared/db";
import { HttpError } from "../errors";

export interface TokenUser {
  id: string;
  email: string;
  name: string;
}

declare module "@fastify/jwt" {
  interface FastifyJWT {
    payload: TokenUser;
    user: TokenUser;
  }
}

declare module "fastify" {
  interface FastifyRequest {
    /** Set by requireApiKey. */
    apiKeyProject: Project | null;
  }
}

/** Any signed-in user. Routes that take a resource ID use requireAccess instead. */
export async function authenticate(request: FastifyRequest, _reply?: FastifyReply): Promise<void> {
  try {
    await request.jwtVerify();
  } catch {
    throw new HttpError(401, "unauthorized", "Sign in again: the token is missing, invalid or expired");
  }
}

/** Workers identify themselves with their project's API key. */
export function requireApiKey(db: Db) {
  return async (request: FastifyRequest): Promise<void> => {
    const key = request.headers["x-api-key"];
    if (typeof key !== "string" || !key) {
      throw new HttpError(401, "unauthorized", "Missing x-api-key header");
    }
    const [project] = await db.select().from(projects).where(eq(projects.apiKeyHash, hashApiKey(key))).limit(1);
    if (!project) throw new HttpError(401, "unauthorized", "Invalid API key");
    request.apiKeyProject = project;
  };
}
