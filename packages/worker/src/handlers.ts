import pino from "pino";

const log = pino({ name: "job-handlers" });

export type JobResult = { success: true; data: unknown } | { success: false; error: string };

export type JobHandler = (payload: Record<string, unknown>, jobId: string) => Promise<JobResult>;

interface HttpRequestPayload {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string | Record<string, unknown>;
  timeoutMs?: number;
}

const handlers: Record<string, JobHandler> = {
  /**
   * Real HTTP Request Execution
   * Executes an HTTP request to a target URL, records the status code and latency,
   * and fails the job if the server returns a 5xx error or times out.
   */
  "http-request": async (payload, jobId) => {
    const p = payload as unknown as HttpRequestPayload;
    if (!p.url) {
      return { success: false, error: "Missing 'url' in job payload." };
    }

    const method = (p.method ?? "POST").toUpperCase();
    const headers = p.headers ?? { "Content-Type": "application/json" };
    const timeoutMs = p.timeoutMs ?? 30000;

    let bodyStr: string | undefined = undefined;
    if (p.body && ["POST", "PUT", "PATCH"].includes(method)) {
      bodyStr = typeof p.body === "string" ? p.body : JSON.stringify(p.body);
    }

    log.info({ jobId, method, url: p.url }, "Dispatching HTTP request");

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const startTime = Date.now();
      const res = await fetch(p.url, {
        method,
        headers,
        body: bodyStr,
        signal: controller.signal,
      });
      const responseTime = Date.now() - startTime;

      clearTimeout(timeoutId);

      // Attempt to parse response body if possible, fallback to text
      let responseBody: any = null;
      const text = await res.text().catch(() => "");
      try {
        responseBody = text ? JSON.parse(text) : null;
      } catch {
        responseBody = text.length > 500 ? text.slice(0, 500) + "..." : text;
      }

      // If server returns a 5xx error, it indicates a failure on the remote end,
      // so we throw to trigger a retry.
      if (res.status >= 500) {
        throw new Error(`HTTP ${res.status} Internal Server Error from remote endpoint.`);
      }

      log.info({ jobId, status: res.status, responseTime }, "HTTP request completed");

      return {
        success: true,
        data: {
          statusCode: res.status,
          responseTime,
          responseBody,
        },
      };
    } catch (err: any) {
      clearTimeout(timeoutId);
      if (err.name === "AbortError") {
        throw new Error(`HTTP request timed out after ${timeoutMs}ms.`);
      }
      throw new Error(`HTTP request failed: ${err.message}`);
    }
  },

  /**
   * Default/catch-all handler
   */
  default: async (payload) => {
    return { 
      success: false, 
      error: "No handler found for this job type. Please use 'http-request'." 
    };
  },
};

export function getHandler(jobName: string): JobHandler {
  // Match by prefix
  for (const [key, handler] of Object.entries(handlers)) {
    if (jobName.startsWith(key)) return handler;
  }
  return handlers.default;
}
