import { randomBytes } from "node:crypto";
import postgres from "postgres";
import { createDb, loadEnv, requireEnv, runMigrations, type DbHandle } from "@job-scheduler/shared/db";

export function serverUrl(): string {
  loadEnv();
  return process.env.TEST_DATABASE_URL || requireEnv("DATABASE_URL");
}

export function databaseUrl(name: string): string {
  const url = new URL(serverUrl());
  url.pathname = `/${name}`;
  return url.toString();
}

async function onServer<T>(run: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const sql = postgres(serverUrl(), { max: 1, onnotice: () => {}, connect_timeout: 5 });
  try {
    return await run(sql);
  } finally {
    await sql.end();
  }
}

export async function createDatabase(label: string, options: { migrate?: boolean } = {}): Promise<string> {
  const name = `jobflow_test_${label}_${randomBytes(4).toString("hex")}`;
  const template = process.env.TEST_TEMPLATE;
  await onServer((sql) => sql.unsafe(`CREATE DATABASE ${name}${options.migrate && template ? ` TEMPLATE ${template}` : ""}`));
  if (options.migrate && !template) {
    const { db, close } = createDb(databaseUrl(name), { max: 1 });
    await runMigrations(db);
    await close();
  }
  return name;
}

export async function dropDatabase(name: string): Promise<void> {
  await onServer((sql) => sql.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`));
}

export interface TestDatabase extends DbHandle {
  url: string;
  drop: () => Promise<void>;
}

/** A migrated, empty database for one test file. */
export async function testDatabase(label: string, max = 10): Promise<TestDatabase> {
  const name = await createDatabase(label, { migrate: true });
  const handle = createDb(databaseUrl(name), { max });
  return {
    ...handle,
    url: databaseUrl(name),
    drop: async () => {
      await handle.close();
      await dropDatabase(name);
    },
  };
}
