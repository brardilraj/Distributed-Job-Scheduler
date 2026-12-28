import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";

/**
 * Loads the repository's `.env`, looking upwards from the working directory so
 * that it works from the root, from a package and from a compiled build.
 * Variables that are already set win, which is what Docker and CI need.
 */
export function loadEnv(): string | null {
  for (let dir = process.cwd(); ; dir = path.dirname(dir)) {
    const file = path.join(dir, ".env");
    if (fs.existsSync(file)) {
      dotenv.config({ path: file });
      return file;
    }
    if (dir === path.dirname(dir)) return null;
  }
}

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is not set. Run "npm run setup", or copy .env.example to .env and fill it in.`);
  }
  return value;
}

export function intEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) throw new Error(`${name} must be a whole number, got "${raw}"`);
  return value;
}
