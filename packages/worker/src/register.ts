import type { Logger } from "pino";
import type { WorkerConfig } from "./config";

export interface Registration {
  id: string;
  projectId: string;
  projectQueues: string[];
}

/** The API answered and said no. Trying again would not help. */
export class RegistrationRejected extends Error {}

const RETRY_DELAY_MS = 1000;

export async function register(
  config: Pick<WorkerConfig, "apiUrl" | "apiKey" | "name" | "concurrency" | "queues">,
  handlers: string[],
  log: Logger,
  maxAttempts = 30
): Promise<Registration> {
  let lastError = "";
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await fetch(`${config.apiUrl}/api/workers/register`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": config.apiKey },
        body: JSON.stringify({
          hostname: config.name,
          pid: process.pid,
          concurrency: config.concurrency,
          queues: config.queues ?? [],
          metadata: { nodeVersion: process.version, handlers },
        }),
        signal: AbortSignal.timeout(5000),
      });
      if (response.ok) return (await response.json()) as Registration;

      const body = await response.text();
      if (response.status === 401 || response.status === 403) {
        throw new RegistrationRejected(
          `The API at ${config.apiUrl} rejected PROJECT_API_KEY (HTTP ${response.status}). ` +
            `Run "npm run setup" to create a working key, or generate one under Settings in the dashboard.`
        );
      }
      if (response.status >= 400 && response.status < 500 && response.status !== 429) {
        throw new RegistrationRejected(`The API rejected this worker (HTTP ${response.status}): ${body}`);
      }
      lastError = `HTTP ${response.status}: ${body.slice(0, 200)}`;
    } catch (err) {
      if (err instanceof RegistrationRejected) throw err;
      const cause = (err as Error).cause as { code?: string } | undefined;
      lastError = `cannot reach ${config.apiUrl} (${cause?.code ?? (err as Error).message})`;
    }
    log.warn(`Registration attempt ${attempt} of ${maxAttempts} failed: ${lastError}`);
    if (attempt < maxAttempts) await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
  }
  throw new Error(`Could not register after ${maxAttempts} attempts. Last error: ${lastError}`);
}
