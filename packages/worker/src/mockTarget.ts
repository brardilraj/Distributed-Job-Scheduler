/**
 * A small HTTP server for the demo jobs to call, so the demo needs no internet
 * access. It is a stand-in for the services a real project would talk to.
 */
import http from "node:http";
import { loadEnv, intEnv } from "@job-scheduler/shared/db";

loadEnv();
const port = intEnv("MOCK_TARGET_PORT", 4010);
const host = process.env.MOCK_TARGET_HOST ?? "127.0.0.1";
const flakyCalls = new Map<string, number>();

const ERROR_BODIES: Record<number, object> = {
  401: { error: "invalid_token", message: "The access token expired" },
  404: { error: "not_found" },
  500: { error: "internal_error", message: "Unhandled exception in invoice renderer" },
  503: { error: "unavailable", message: "Service is starting" },
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
  const send = (status: number, body: object) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  req.resume();

  const [, route, arg] = url.pathname.split("/");
  switch (route) {
    // /status/503 answers with that status
    case "status": {
      const status = Number(arg);
      return send(status >= 200 && status <= 599 ? status : 400, ERROR_BODIES[status] ?? { status });
    }
    // /slow/20000 answers after 20 seconds
    case "slow": {
      const timer = setTimeout(() => send(200, { ok: true, waitedMs: Number(arg) }), Math.min(Number(arg) || 0, 120_000));
      res.on("close", () => clearTimeout(timer));
      return;
    }
    // /flaky/order-7?failures=2 fails twice for that key, then succeeds
    case "flaky": {
      const calls = (flakyCalls.get(arg ?? "") ?? 0) + 1;
      flakyCalls.set(arg ?? "", calls);
      return calls <= Number(url.searchParams.get("failures") ?? 1)
        ? send(503, ERROR_BODIES[503]!)
        : send(200, { ok: true, calls });
    }
    default:
      return send(200, { ok: true, path: url.pathname });
  }
});

server.listen(port, host, () => console.log(`Mock target listening on http://${host}:${port}`));
