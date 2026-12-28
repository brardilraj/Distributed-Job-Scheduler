/**
 * `npm test`. Prepares one migrated template database, then runs the test files
 * in parallel. Each file copies the template, so files never share data.
 *
 * Uses the server in TEST_DATABASE_URL, or in DATABASE_URL. Only databases that
 * start with "jobflow_test_" are created and dropped there.
 *
 *   npm test                 all files
 *   npm test -- agent http   files whose name contains "agent" or "http"
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createDatabase, dropDatabase, serverUrl } from "./helpers/database";

async function main(): Promise<number> {
  const filters = process.argv.slice(2);
  const files = fs
    .readdirSync(__dirname)
    .filter((f) => f.endsWith(".test.ts") && (filters.length === 0 || filters.some((x) => f.includes(x))))
    .map((f) => path.join(__dirname, f));
  if (files.length === 0) {
    console.error(`No test file matches: ${filters.join(", ")}`);
    return 1;
  }

  let template: string;
  try {
    template = await createDatabase("template", { migrate: true });
  } catch (err) {
    const { host } = new URL(serverUrl());
    console.error(`The tests need PostgreSQL at ${host}: ${(err as Error).message || (err as { code?: string }).code}`);
    console.error("Start it with: docker compose up -d postgres, or set TEST_DATABASE_URL.");
    return 1;
  }
  try {
    const result = spawnSync(process.execPath, ["--import", "tsx", "--test", "--test-timeout=60000", ...files], {
      stdio: "inherit",
      env: { ...process.env, TEST_TEMPLATE: template, NODE_ENV: "test" },
    });
    return result.status ?? 1;
  } finally {
    await dropDatabase(template);
  }
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err);
    process.exit(1);
  }
);
