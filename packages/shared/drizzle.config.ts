import { defineConfig } from "drizzle-kit";

// Used by `npm run db:generate` to turn schema changes into SQL files.
// Applying them is done by `npm run db:migrate`, which never prompts.
export default defineConfig({
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  dialect: "postgresql",
});
