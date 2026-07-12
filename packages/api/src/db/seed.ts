// @ts-nocheck
import path from "path";
import dotenv from "dotenv";
dotenv.config({ path: path.resolve(__dirname, "../../../../.env") });

import { db } from "./index";
import { users, organizations, orgMembers, projects, queues, jobs, scheduledJobs } from "./schema";
import bcrypt from "bcryptjs";
import { sql } from "drizzle-orm";

async function seed() {
  console.log("🌱 Seeding database...");

  try {
    // Create admin user
    const passwordHash = await bcrypt.hash("Jf#Demo2024!", 10);
    const [user] = await db
      .insert(users)
      .values({ email: "demo@jobflow.dev", passwordHash, name: "Admin User", globalRole: "admin" })
      .onConflictDoUpdate({ target: users.email, set: { name: "Admin User" } })
      .returning();
    console.log("✅ Created user: demo@jobflow.dev / Jf#Demo2024!");

    // Create organization
    const [org] = await db
      .insert(organizations)
      .values({ name: "Demo Organization", slug: "demo-org" })
      .onConflictDoUpdate({ target: organizations.slug, set: { name: "Demo Organization" } })
      .returning();
    console.log("✅ Created organization: Demo Organization");

    // Add user to org
    await db
      .insert(orgMembers)
      .values({ orgId: org.id, userId: user.id } as any)
      .onConflictDoNothing();

    // Create project with API key
    const apiKey = `sk_live_${Math.random().toString(36).slice(2, 18)}`;
    const [project] = await db
      .insert(projects)
      .values({ orgId: org.id, name: "Demo Project", slug: "demo-project", apiKey } as any)
      .onConflictDoUpdate({
        target: [projects.orgId, projects.slug],
        set: { name: "Demo Project" },
      })
      .returning();
    console.log(`✅ Created project: Demo Project`);
    console.log(`   API Key: ${apiKey}`);

    // Create queues
    const queueDefs = [
      { name: "email-notifications", description: "Email delivery jobs", priority: 3, concurrencyLimit: 20 },
      { name: "data-processing", description: "ETL and data transformation", priority: 5, concurrencyLimit: 10 },
      { name: "webhooks", description: "Outbound webhook delivery", priority: 4, concurrencyLimit: 15 },
      { name: "default", description: "General purpose queue", priority: 5, concurrencyLimit: 10 },
    ];

    const createdQueues: any[] = [];
    for (const qDef of queueDefs) {
      const [q] = await db
        .insert(queues)
        .values({ projectId: project.id, ...qDef, deadLetterQueueEnabled: true } as any)
        .onConflictDoUpdate({
          target: [queues.projectId, queues.name],
          set: { description: qDef.description },
        })
        .returning();
      createdQueues.push(q);
    }
    console.log("✅ Created 4 queues");

    // Seed sample jobs
    const jobTemplates = [
      { name: "send-email", statuses: ["completed", "completed", "failed"] },
      { name: "process-data", statuses: ["completed", "queued", "dead"] },
      { name: "send-webhook", statuses: ["completed", "failed", "queued"] },
    ];

    let jobCount = 0;
    for (let i = 0; i < 50; i++) {
      const q = createdQueues[Math.floor(Math.random() * createdQueues.length)];
      const tmpl = jobTemplates[Math.floor(Math.random() * jobTemplates.length)];
      const status = tmpl.statuses[Math.floor(Math.random() * tmpl.statuses.length)];
      const createdAt = new Date(Date.now() - Math.random() * 86400000 * 7);

      await db.insert(jobs).values({
        queueId: q.id,
        name: tmpl.name,
        payload: { userId: `user_${Math.floor(Math.random() * 1000)}` } as any,
        status,
        priority: Math.floor(Math.random() * 9) + 1,
        maxAttempts: 3,
        attemptCount: status === "completed" ? 1 : status === "failed" || status === "dead" ? 3 : 0,
        runAt: createdAt,
        createdAt,
        updatedAt: createdAt,
        completedAt: status === "completed" ? new Date(createdAt.getTime() + Math.random() * 5000) : null,
        failedAt: ["failed", "dead"].includes(status) ? new Date(createdAt.getTime() + Math.random() * 5000) : null,
        elapsedMs: status === "completed" ? Math.floor(Math.random() * 4000) + 100 : null,
        errorMessage: ["failed", "dead"].includes(status) ? "Simulated failure for demo purposes" : null,
      } as any);
      jobCount++;
    }
    console.log(`✅ Created ${jobCount} sample jobs`);

    // Create a scheduled job
    await db
      .insert(scheduledJobs)
      .values({
        queueId: createdQueues[1].id,
        name: "daily-data-sync",
        cronExpression: "0 0 * * *",
        payload: { type: "full-sync" } as any,
        maxAttempts: 3,
        enabled: true,
        nextRunAt: new Date(Date.now() + 86400000),
      } as any)
      .onConflictDoNothing();
    console.log("✅ Created scheduled job: daily-data-sync");

    console.log("\n🎉 Seed complete!");
    console.log("═══════════════════════════════");
    console.log("  Login:    demo@jobflow.dev");
    console.log("  Password: Jf#Demo2024!");
    console.log(`  API Key:  ${apiKey}`);
    console.log("═══════════════════════════════\n");
    console.log("  ⚠️  Copy the API Key into your .env as PROJECT_API_KEY=");
  } catch (err) {
    console.error("❌ Seed failed:", err);
    process.exit(1);
  }

  process.exit(0);
}

seed();
