import path from "node:path";
import { sql } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import type { Db } from "./client";

const migrationsFolder = path.resolve(__dirname, "../../drizzle");

/** Applies pending SQL migrations. Never prompts, and is safe to run again. */
export async function runMigrations(db: Db): Promise<void> {
  await baselineExistingDatabase(db);
  await migrate(db, { migrationsFolder });
}

/**
 * Databases created with the old `drizzle-kit push` command have the initial
 * tables but no migration history. Record the first migration as applied, so
 * the remaining ones upgrade that database in place and keep its data.
 */
async function baselineExistingDatabase(db: Db): Promise<void> {
  const [state] = await db.execute<{ has_tables: boolean; has_history: boolean }>(sql`
    SELECT to_regclass('public.jobs') IS NOT NULL AS has_tables,
           to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS has_history
  `);
  if (!state?.has_tables || state.has_history) return;

  const initial = readMigrationFiles({ migrationsFolder })[0]!;
  await db.transaction(async (tx) => {
    await tx.execute(sql`CREATE SCHEMA IF NOT EXISTS drizzle`);
    await tx.execute(sql`
      CREATE TABLE drizzle.__drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint)
    `);
    await tx.execute(sql`
      INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES (${initial.hash}, ${initial.folderMillis})
    `);
  });
}
