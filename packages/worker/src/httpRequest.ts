import http from "node:http";
import https from "node:https";
import net from "node:net";
import { z } from "zod/v4";
import type { JobHandler } from "./handlers";
import { BlockedTargetError, isPrivateAddress, publicOnlyLookup } from "./networkGuard";

const MAX_BODY_BYTES = 64 * 1024;

export const httpRequestPayload = z.object({
  url: z
    .string()
    .url()
    .refine((u) => /^https?:\/\//i.test(u), "must start with http:// or https://"),
  method: z
    .string()
    .transform((m) => m.toUpperCase())
    .pipe(z.enum(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]))
    .default("POST"),
  headers: z.record(z.string(), z.string()).default({}),
  body: z.union([z.string(), z.record(z.string(), z.unknown()), z.array(z.unknown())]).optional(),
  timeoutMs: z.number().int().min(1).max(300_000).default(30_000),
  /** Status codes that count as success. Without it, any 2xx does. */
  expectedStatus: z.array(z.number().int().min(100).max(599)).min(1).optional(),
});

/** Credentials and query strings often hold secrets, so logs show neither. */
function displayUrl(url: URL): string {
  return `${url.protocol}//${url.host}${url.pathname}`;
}

interface HttpResult {
  status: number;
  statusText: string;
  body: string;
}

/**
 * `http-request`: succeeds when the response status is 2xx, or is listed in
 * `expectedStatus`. Everything else fails the attempt, including 3xx (redirects
 * are not followed) and 4xx.
 */
export function createHttpRequestHandler(options: { allowPrivateTargets: boolean }): JobHandler {
  return async (rawPayload, ctx) => {
    const parsed = httpRequestPayload.safeParse(rawPayload);
    if (!parsed.success) {
      const problems = parsed.error.issues.map((i) => `${i.path.join(".") || "payload"}: ${i.message}`).join("; ");
      throw new Error(`Invalid payload: ${problems}`);
    }
    const payload = parsed.data;
    const url = new URL(payload.url);
    const target = `${payload.method} ${displayUrl(url)}`;

    await ctx.log("info", `Sending ${target}`, { timeoutMs: payload.timeoutMs });
    const startedAt = Date.now();
    const res = await send(url, payload, options.allowPrivateTargets);
    const responseTimeMs = Date.now() - startedAt;

    const ok = payload.expectedStatus ? payload.expectedStatus.includes(res.status) : res.status >= 200 && res.status < 300;
    await ctx.log(ok ? "info" : "warn", `Received HTTP ${res.status} in ${responseTimeMs}ms`, {
      statusCode: res.status,
      ...(ok ? {} : { responseBody: res.body.slice(0, 500) }),
    });
    if (!ok) throw new Error(`HTTP ${res.status} ${res.statusText} from ${target}`.replace("  ", " "));

    return { statusCode: res.status, responseTimeMs, body: parseBody(res.body) };
  };
}

function parseBody(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text.slice(0, 2000);
  }
}

function send(url: URL, payload: z.infer<typeof httpRequestPayload>, allowPrivate: boolean): Promise<HttpResult> {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  // An address in the URL skips DNS, so it has to be checked here.
  if (!allowPrivate && net.isIP(host) && isPrivateAddress(host)) {
    return Promise.reject(new BlockedTargetError(host, host));
  }

  const hasBody = payload.body !== undefined && !["GET", "HEAD"].includes(payload.method);
  const body = !hasBody ? undefined : typeof payload.body === "string" ? payload.body : JSON.stringify(payload.body);
  const headers: Record<string, string> = { ...payload.headers };
  if (body !== undefined) {
    if (!Object.keys(headers).some((h) => h.toLowerCase() === "content-type")) headers["content-type"] = "application/json";
    headers["content-length"] = String(Buffer.byteLength(body));
  }

  return new Promise<HttpResult>((resolve, reject) => {
    // Remembered so that a timeout can say how far the request got.
    let phase = "resolving the host name";
    const signal = AbortSignal.timeout(payload.timeoutMs);

    const fail = (err: Error) => {
      if (signal.aborted) {
        reject(new Error(`HTTP request timed out after ${payload.timeoutMs}ms while ${phase} (${url.host})`));
      } else if (err instanceof BlockedTargetError) {
        reject(err);
      } else {
        reject(new Error(`HTTP request failed: ${networkMessage(err)}`));
      }
    };

    const req = (url.protocol === "https:" ? https : http).request(
      url,
      { method: payload.method, headers, signal, agent: false, lookup: allowPrivate ? undefined : publicOnlyLookup },
      (res) => {
        phase = "reading the response body";
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (chunk: Buffer) => {
          if (size < MAX_BODY_BYTES) chunks.push(chunk.subarray(0, MAX_BODY_BYTES - size));
          size += chunk.length;
        });
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            statusText: res.statusMessage ?? "",
            body: Buffer.concat(chunks).toString("utf8"),
          })
        );
        res.on("error", fail);
      }
    );
    req.on("socket", (socket) => {
      if (net.isIP(host)) phase = "connecting";
      socket.on("lookup", () => (phase = "connecting"));
      socket.on("connect", () => (phase = "waiting for a response, connection was open"));
    });
    req.on("error", fail);
    req.end(body);
  });
}

function networkMessage(err: Error): string {
  // With several addresses for one name, Node reports one error per address.
  if (err instanceof AggregateError && err.errors[0] instanceof Error) return err.errors[0].message;
  return err.message || (err as NodeJS.ErrnoException).code || err.name;
}
