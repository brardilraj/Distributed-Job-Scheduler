import { createDb, loadEnv, requireEnv, runMigrations } from "@job-scheduler/shared/db";

loadEnv();
const { db, close } = createDb(requireEnv("DATABASE_URL"), { max: 1 });
runMigrations(db)
  .then(() => console.log("Database schema is up to date"))
  .catch((err: Error) => {
    console.error(`Migration failed: ${err.message}`);
    process.exitCode = 1;
  })
  .finally(close);
