/**
 * `npm run setup`: creates or completes `.env`, applies the schema and adds the
 * demo data. It never prompts, and running it again changes nothing that is
 * already there.
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parse } from "dotenv";
import { sql } from "drizzle-orm";
import { createDb, generateApiKey, loadEnv, requireEnv, runMigrations, type Db } from "@job-scheduler/shared/db";
import { DEMO_EMAIL, DEMO_PASSWORD, DEMO_QUEUES, seedDemo } from "./seedDemo";

const ROOT = path.resolve(__dirname, "../../../..");
const ENV_FILE = path.join(ROOT, ".env");
const EXAMPLE_FILE = path.join(ROOT, ".env.example");

/** Creates `.env`, or adds variables that a `.env` from an older version lacks. */
function completeEnvFile(): void {
  if (!fs.existsSync(EXAMPLE_FILE)) return; // inside a container the variables come from Docker
  const example = fs.readFileSync(EXAMPLE_FILE, "utf8");
  if (!fs.existsSync(ENV_FILE)) {
    fs.writeFileSync(ENV_FILE, example.replace(/^JWT_SECRET=.*$/m, `JWT_SECRET=${randomBytes(32).toString("hex")}`));
    console.log("Created .env from .env.example");
    return;
  }
  const current = parse(fs.readFileSync(ENV_FILE));
  const missing = Object.entries(parse(example)).filter(([key]) => !(key in current));
  if (missing.length === 0) return;
  fs.appendFileSync(ENV_FILE, `\n# Added by npm run setup\n${missing.map(([k, v]) => `${k}=${v}`).join("\n")}\n`);
  console.log(`Added to .env: ${missing.map(([k]) => k).join(", ")}`);
}

/** The worker reads its key from PROJECT_API_KEY, so that variable decides the demo project's key. */
function demoApiKey(): string {
  // An empty variable in the shell hides the one in .env. Without the second look,
  // the key in .env would be replaced although a worker may be using it.
  const saved = fs.existsSync(ENV_FILE) ? parse(fs.readFileSync(ENV_FILE)).PROJECT_API_KEY : undefined;
  const existing = process.env.PROJECT_API_KEY?.trim() || saved?.trim();
  if (existing) return existing;
  const key = generateApiKey();
  if (fs.existsSync(ENV_FILE)) {
    const env = fs.readFileSync(ENV_FILE, "utf8");
    const line = `PROJECT_API_KEY=${key}`;
    fs.writeFileSync(ENV_FILE, /^PROJECT_API_KEY=.*$/m.test(env) ? env.replace(/^PROJECT_API_KEY=.*$/m, line) : `${env}\n${line}\n`);
    console.log("Saved a new PROJECT_API_KEY to .env");
  } else {
    console.log(`PROJECT_API_KEY=${key}`);
  }
  return key;
}

/** A database that has just been started needs a moment before it answers. */
async function waitForDatabase(db: Db): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await db.execute(sql`SELECT 1`);
      return;
    } catch (err) {
      if (attempt >= 20) {
        const { host } = new URL(requireEnv("DATABASE_URL"));
        throw new Error(`Cannot connect to PostgreSQL at ${host}: ${(err as Error).message || (err as { code?: string }).code}`);
      }
      if (attempt === 1) console.log("Waiting for PostgreSQL...");
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}

async function main(): Promise<void> {
  const seedOnly = process.argv.includes("--seed-only");
  if (!seedOnly) completeEnvFile();
  loadEnv();
  const { db, close } = createDb(requireEnv("DATABASE_URL"), { max: 2 });
  try {
    await waitForDatabase(db);
    if (!seedOnly) {
      await runMigrations(db);
      console.log("Database schema is up to date");
    }
    const { created } = await seedDemo(db, {
      apiKey: demoApiKey(),
      targetUrl: process.env.DEMO_TARGET_URL || `http://localhost:${process.env.MOCK_TARGET_PORT || 4010}`,
    });
    console.log(created ? "Added the demo data" : "The demo data is already there");
  } finally {
    await close();
  }

  const watched = (process.env.WORKER_QUEUES ?? "").split(",").map((q) => q.trim()).filter((q) => q && q !== "*");
  const ignored = watched.length > 0 ? DEMO_QUEUES.filter((q) => !watched.includes(q)) : [];
  if (ignored.length > 0) {
    console.warn(
      `\nWarning: WORKER_QUEUES limits the worker to ${watched.join(", ")}.\n` +
        `Jobs in ${ignored.join(", ")} will not run. Clear WORKER_QUEUES in .env to watch every queue.`
    );
  }
  const next = process.env.NODE_ENV === "production" ? "" : " Start everything with: npm run dev"; // in a container it is starting already
  console.log(`\nReady.${next}\n\n  Dashboard  http://localhost:5173\n  Email      ${DEMO_EMAIL}\n  Password   ${DEMO_PASSWORD}\n`);
}

main().catch((err: Error) => {
  console.error(`\nSetup failed: ${err.message}`);
  process.exitCode = 1;
});
