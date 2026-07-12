import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";
import path from "path";
import dotenv from "dotenv";
dotenv.config({ path: path.resolve(__dirname, "../../../../.env") });


const connectionString = process.env.DATABASE_URL!;

// Singleton connection pool
const queryClient = postgres(connectionString, {
  max: 20,
  idle_timeout: 20,
  connect_timeout: 30,
  onnotice: () => {}, // suppress notices
});

export const db = drizzle(queryClient, { schema, logger: process.env.NODE_ENV === "development" });

export type DB = typeof db;
