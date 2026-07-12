// @ts-nocheck
import { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { z } from "zod";
import bcrypt from "bcryptjs";
import { db } from "../db";
import { users, organizations, orgMembers } from "../db/schema";
import { eq } from "drizzle-orm";
import { v4 as uuidv4 } from "uuid";
import { authenticate } from "../middleware/auth";

const registerSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  name: z.string().min(2).max(100),
  orgName: z.string().min(2).max(100).optional(),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string(),
});

export async function authRoutes(app: FastifyInstance) {
  // POST /api/auth/register
  app.post("/register", async (request: FastifyRequest, reply: FastifyReply) => {
    const body = registerSchema.parse(request.body);
    const { email, password, name, orgName } = body;

    // Check duplicate email
    const existing = await db.select().from(users).where(eq(users.email, email)).limit(1);
    if (existing.length > 0) {
      return reply.code(409).send({ error: "Conflict", message: "Email already registered" });
    }

    const passwordHash = await bcrypt.hash(password, 12);
    const userId = uuidv4();

    // Determine if first user (becomes global admin)
    const allUsers = await db.select({ id: users.id }).from(users).limit(1);
    const isFirstUser = allUsers.length === 0;

    const [user] = await db
      .insert(users)
      .values({
        email,
        passwordHash,
        name,
        globalRole: isFirstUser ? "admin" : "member",
      })
      .returning();

    // Always ensure an organization exists for the user
    let org;
    if (orgName) {
      const slug = orgName.toLowerCase().replace(/[^a-z0-9]/g, "-").replace(/-+/g, "-");
      [org] = await db
        .insert(organizations)
        .values({ name: orgName, slug: `${slug}-${userId.slice(0, 8)}` })
        .returning();
    } else {
      const defaultOrgName = `${name.split(' ')[0]}'s Workspace`;
      const slug = defaultOrgName.toLowerCase().replace(/[^a-z0-9]/g, "-").replace(/-+/g, "-");
      [org] = await db
        .insert(organizations)
        .values({ name: defaultOrgName, slug: `${slug}-${userId.slice(0, 8)}` })
        .returning();
    }
    
    // Add user to the org
    await db.insert(orgMembers).values({ orgId: org.id, userId: user.id } as any);

    // Create a default project for this org so the UI has something to load
    const crypto = require("crypto");
    const apiKey = "jf_" + crypto.randomBytes(24).toString("hex");
    const [project] = await db.insert(require("../db/schema").projects).values({
      orgId: org.id,
      name: "Default Project",
      slug: "default",
      apiKey: apiKey,
      description: "Automatically created project",
    }).returning();
    
    // Create a default queue as well to make it completely ready to use
    await db.insert(require("../db/schema").queues).values({
      projectId: project.id,
      name: "default",
      description: "Default queue",
      priority: 5,
      concurrencyLimit: 10,
    });

    const token = app.jwt.sign({ id: user.id, email: user.email, name: user.name, globalRole: user.globalRole! }, { expiresIn: "7d" });

    return reply.code(201).send({
      token,
      user: { id: user.id, email: user.email, name: user.name, globalRole: user.globalRole },
    });
  });

  // POST /api/auth/login
  app.post("/login", async (request: FastifyRequest, reply: FastifyReply) => {
    const body = loginSchema.parse(request.body);
    const { email, password } = body;

    const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
    if (!user) {
      return reply.code(401).send({ error: "Unauthorized", message: "Invalid credentials" });
    }

    const valid = await bcrypt.compare(password, user.passwordHash);
    if (!valid) {
      return reply.code(401).send({ error: "Unauthorized", message: "Invalid credentials" });
    }

    const token = app.jwt.sign({ id: user.id, email: user.email, name: user.name, globalRole: user.globalRole! }, { expiresIn: "7d" });

    return { token, user: { id: user.id, email: user.email, name: user.name, globalRole: user.globalRole } };
  });

  // GET /api/auth/me
  app.get("/me", { preHandler: authenticate }, async (request: FastifyRequest, reply: FastifyReply) => {
    const [user] = await db
      .select({ id: users.id, email: users.email, name: users.name, globalRole: users.globalRole, createdAt: users.createdAt })
      .from(users)
      .where(eq(users.id, request.user.id))
      .limit(1);

    if (!user) return reply.code(404).send({ error: "Not Found" });
    return user;
  });

  // POST /api/auth/refresh
  app.post("/refresh", async (request: FastifyRequest, reply: FastifyReply) => {
    const { refreshToken } = request.body as { refreshToken: string };
    try {
      const payload = app.jwt.verify(refreshToken, { key: process.env.JWT_REFRESH_SECRET! }) as any;
      const [user] = await db.select().from(users).where(eq(users.id, payload.id)).limit(1);
      if (!user) return reply.code(401).send({ error: "Unauthorized" });

      const token = app.jwt.sign({ id: user.id, email: user.email, name: user.name, globalRole: user.globalRole! }, { expiresIn: "15m" });
      return { token };
    } catch {
      return reply.code(401).send({ error: "Unauthorized", message: "Invalid refresh token" });
    }
  });
}
