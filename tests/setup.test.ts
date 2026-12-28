import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { eq, sql } from "drizzle-orm";
import { FAILURE_CATEGORIES } from "@job-scheduler/shared";
import {
  createDb,
  deadLetterQueue,
  hashApiKey,
  jobExecutions,
  jobLogs,
  projects,
  runMigrations,
} from "@job-scheduler/shared/db";
import { loadFailure } from "../packages/api/src/agent/failure";
import { ruleBasedDiagnosis } from "../packages/api/src/agent/rules";
import { seedDemo } from "../packages/api/src/db/seedDemo";
import { createDatabase, databaseUrl, dropDatabase, testDatabase } from "./helpers/database";

test("a database made with the old schema push is upgraded and keeps its data and API key", async () => {
  const name = await createDatabase("upgrade");
  const { db, client, close } = createDb(databaseUrl(name), { max: 1 });
  try {
    // drizzle-kit push created exactly these tables, with no migration history.
    await client.unsafe(fs.readFileSync(path.resolve(__dirname, "../packages/shared/drizzle/0000_initial.sql"), "utf8"));
    await db.execute(sql`INSERT INTO organizations (name, slug) VALUES ('Old', 'old')`);
    await db.execute(sql`INSERT INTO projects (org_id, name, slug, api_key) SELECT id, 'Old', 'old', 'sk_live_oldkey123' FROM organizations`);

    await runMigrations(db);
    await runMigrations(db); // running it again is harmless

    const [project] = await db.select().from(projects);
    assert.equal(project!.name, "Old");
    assert.equal(project!.apiKeyHash, hashApiKey("sk_live_oldkey123"), "the old key still works");
  } finally {
    await close();
    await dropDatabase(name);
  }
});

test("the demo seed covers every failure type, is consistent, and can run again", async () => {
  const t = await testDatabase("seed", 2);
  try {
    const options = { apiKey: "jf_first", targetUrl: "http://localhost:4010" };
    const first = await seedDemo(t.db, options);
    assert.equal(first.created, true);

    const entries = await t.db.select().from(deadLetterQueue);
    const categories = new Set<string>();
    for (const entry of entries) {
      const executions = await t.db.select().from(jobExecutions).where(eq(jobExecutions.jobId, entry.jobId));
      assert.equal(executions.length, entry.attemptCount);
      assert.ok(executions.every((e) => e.errorMessage === entry.finalError));
      const logs = await t.db.select().from(jobLogs).where(eq(jobLogs.jobId, entry.jobId));
      assert.ok(logs.length >= entry.attemptCount * 2);
      const failure = await loadFailure(t.db, first.projectId, entry.id);
      categories.add((await ruleBasedDiagnosis(t.db, failure!)).output.category);
    }
    assert.deepEqual([...categories].sort(), FAILURE_CATEGORIES.filter((c) => c !== "unknown").sort());

    const count = async () => (await t.db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM jobs`))[0]!.n;
    const before = await count();
    const second = await seedDemo(t.db, { ...options, apiKey: "jf_second" });
    assert.equal(second.created, false);
    assert.equal(await count(), before);
    const [project] = await t.db.select().from(projects);
    assert.equal(project!.apiKeyHash, hashApiKey("jf_second"), "the key always matches PROJECT_API_KEY");
  } finally {
    await t.drop();
  }
});
