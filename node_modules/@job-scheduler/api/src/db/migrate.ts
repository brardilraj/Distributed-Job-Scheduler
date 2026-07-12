import { migrate } from "drizzle-orm/postgres-js/migrator";
import { db } from "./index";
import path from "path";

async function runMigrations() {
  console.log("Running database migrations...");
  await migrate(db, { migrationsFolder: path.join(__dirname, "migrations") });
  console.log("Migrations complete!");
  process.exit(0);
}

runMigrations().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
