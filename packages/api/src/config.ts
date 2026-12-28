import { intEnv, requireEnv } from "@job-scheduler/shared/db";

const EXAMPLE_SECRET = "change-me-to-a-long-random-string";

export interface ApiConfig {
  databaseUrl: string;
  port: number;
  host: string;
  corsOrigins: string[];
  jwtSecret: string;
  jwtExpiresIn: string;
  rateLimitPerMinute: number;
  staleTimeoutMs: number;
  geminiApiKey: string | null;
  geminiModel: string;
}

export function loadConfig(): ApiConfig {
  const jwtSecret = requireEnv("JWT_SECRET");
  if (process.env.NODE_ENV === "production" && (jwtSecret === EXAMPLE_SECRET || jwtSecret.length < 32)) {
    throw new Error("JWT_SECRET must be a random string of at least 32 characters in production");
  }
  const geminiApiKey = process.env.GEMINI_API_KEY?.trim();
  return {
    databaseUrl: requireEnv("DATABASE_URL"),
    port: intEnv("API_PORT", 3001),
    host: process.env.API_HOST || "127.0.0.1",
    corsOrigins: (process.env.CORS_ORIGIN || "http://localhost:5173").split(",").map((o) => o.trim()),
    jwtSecret,
    jwtExpiresIn: process.env.JWT_EXPIRES_IN || "7d",
    rateLimitPerMinute: intEnv("RATE_LIMIT_PER_MINUTE", 1200),
    staleTimeoutMs: intEnv("WORKER_STALE_TIMEOUT_MS", 30000),
    geminiApiKey: geminiApiKey ? geminiApiKey : null,
    geminiModel: process.env.GEMINI_MODEL || "gemini-3.5-flash-lite",
  };
}
