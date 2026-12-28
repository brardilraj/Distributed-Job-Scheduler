import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { z } from "zod/v4";
import type { AuthResponse, SessionUser } from "@job-scheduler/shared";
import {
  apiKeyColumns,
  generateApiKey,
  organizations,
  orgMembers,
  projects,
  queues,
  users,
} from "@job-scheduler/shared/db";
import type { Deps } from "../deps";
import { HttpError, conflict } from "../errors";
import { authenticate } from "../middleware/auth";

const email = z.string().trim().toLowerCase().email();

const registerBody = z.object({
  email,
  password: z.string().min(8).max(72), // bcrypt ignores anything after 72 bytes
  name: z.string().trim().min(2).max(100),
  orgName: z.string().trim().min(2).max(100).optional(),
});

const loginBody = z.object({ email, password: z.string() });

/** Password guessing gets a much lower limit than normal use. */
const strictLimit = { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } };

export function authRoutes({ db }: Deps) {
  return async (app: FastifyInstance): Promise<void> => {
    const respond = (user: SessionUser): AuthResponse => {
      const session = { id: user.id, email: user.email, name: user.name };
      return { token: app.jwt.sign(session), user: session };
    };

    /** Creates the user with their own organisation, project and default queue. */
    app.post("/register", strictLimit, async (request, reply) => {
      const body = registerBody.parse(request.body);
      const passwordHash = await bcrypt.hash(body.password, 12);
      const orgName = body.orgName ?? `${body.name.split(" ")[0]}'s Workspace`;
      const slug = orgName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

      const user = await db.transaction(async (tx) => {
        const [created] = await tx
          .insert(users)
          .values({ email: body.email, passwordHash, name: body.name })
          .onConflictDoNothing({ target: users.email })
          .returning();
        if (!created) throw conflict("This email is already registered");

        const [org] = await tx
          .insert(organizations)
          .values({ name: orgName, slug: `${slug}-${randomUUID().slice(0, 8)}` })
          .returning();
        await tx.insert(orgMembers).values({ orgId: org!.id, userId: created.id, role: "owner" });
        const [project] = await tx
          .insert(projects)
          .values({ orgId: org!.id, name: "Default Project", slug: "default", ...apiKeyColumns(generateApiKey()) })
          .returning();
        await tx.insert(queues).values({ projectId: project!.id, name: "default", description: "Default queue" });
        return created;
      });
      return reply.code(201).send(respond(user));
    });

    app.post("/login", strictLimit, async (request) => {
      const body = loginBody.parse(request.body);
      const [user] = await db.select().from(users).where(eq(users.email, body.email)).limit(1);
      if (!user || !(await bcrypt.compare(body.password, user.passwordHash))) {
        throw new HttpError(401, "unauthorized", "Wrong email or password");
      }
      return respond(user);
    });

    app.get("/me", { preHandler: authenticate }, async (request): Promise<SessionUser> => {
      const [user] = await db
        .select({ id: users.id, email: users.email, name: users.name })
        .from(users)
        .where(eq(users.id, request.user.id));
      if (!user) throw new HttpError(401, "unauthorized", "This account no longer exists");
      return user;
    });
  };
}
