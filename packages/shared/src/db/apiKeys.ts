import { createHash, randomBytes } from "node:crypto";

/**
 * A key is 256 random bits, so a plain SHA-256 is enough: there is no guessable
 * input for a slow password hash to protect.
 */
export function hashApiKey(key: string): string {
  return createHash("sha256").update(key, "utf8").digest("hex");
}

export function apiKeyColumns(key: string): { apiKeyHash: string; apiKeyPrefix: string } {
  return { apiKeyHash: hashApiKey(key), apiKeyPrefix: key.slice(0, 7) };
}

export function generateApiKey(): string {
  return `jf_${randomBytes(32).toString("hex")}`;
}
