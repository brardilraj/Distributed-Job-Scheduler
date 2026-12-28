import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { errorSignature } from "@job-scheduler/shared";
import { createHandlers } from "../packages/worker/src/handlers";
import { isPrivateAddress } from "../packages/worker/src/networkGuard";

let server: http.Server;
let base: string;
before(async () => {
  server = http.createServer((req, res) => {
    if (req.url === "/hang") return;
    if (req.url === "/redirect") return void res.writeHead(302, { location: "/status/200" }).end();
    if (req.url === "/echo") {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => res.end(JSON.stringify({ method: req.method, type: req.headers["content-type"], body })));
      return;
    }
    res.writeHead(Number(/^\/status\/(\d+)/.exec(req.url!)?.[1] ?? 404)).end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
});

const logs: string[] = [];
const run = (payload: Record<string, unknown>, allowPrivateTargets = true) =>
  createHandlers({ allowPrivateTargets }).find("http-request:label")(payload, {
    jobId: "j",
    attempt: 1,
    log: async (_level, message) => void logs.push(message),
  });

test("only 2xx is a success, unless expectedStatus says otherwise", async () => {
  assert.equal(((await run({ url: `${base}/status/204` })) as { statusCode: number }).statusCode, 204);
  for (const status of [400, 401, 404, 429, 500, 503]) {
    await assert.rejects(run({ url: `${base}/status/${status}` }), new RegExp(`^Error: HTTP ${status} `));
  }
  await assert.rejects(run({ url: `${base}/redirect` }), /HTTP 302/, "redirects are not followed");
  await run({ url: `${base}/status/404`, expectedStatus: [404] });
  await assert.rejects(run({ url: `${base}/status/200`, expectedStatus: [404] }), /HTTP 200/);
});

test("the request body is sent as JSON", async () => {
  const result = (await run({ url: `${base}/echo`, method: "put", body: { a: 1 } })) as { body: unknown };
  assert.deepEqual(result.body, { method: "PUT", type: "application/json", body: '{"a":1}' });
});

test("errors say what happened and how far the request got", async () => {
  await assert.rejects(run({ url: `${base}/hang`, timeoutMs: 150 }), /timed out after 150ms while waiting for a response, connection was open/);
  await assert.rejects(run({ url: "http://127.0.0.1:1/" }), /ECONNREFUSED/);
  await assert.rejects(run({ url: "http://no-such-host.invalid/" }), /ENOTFOUND|EAI_AGAIN/);
  await assert.rejects(run({}), /Invalid payload: url/);
  await assert.rejects(run({ url: "file:///etc/passwd" }), /Invalid payload: url/);
  assert.throws(() => createHandlers({ allowPrivateTargets: true }).find("send-email"), /No handler registered for job "send-email"/);
});

test("private addresses are blocked unless allowed, by address and by name", async () => {
  await assert.rejects(run({ url: `${base}/status/200` }, false), /Blocked request to private address 127\.0\.0\.1/);
  await assert.rejects(run({ url: "http://localhost:80/" }, false), /Blocked request to private address/);
  await assert.rejects(run({ url: "http://169.254.169.254/latest/meta-data" }, false), /Blocked/);
  await assert.rejects(run({ url: "http://[::1]/" }, false), /Blocked/);
  await assert.rejects(run({ url: "http://2130706433/" }, false), /Blocked/, "127.0.0.1 written as one number");
  for (const address of ["10.1.2.3", "172.16.0.1", "192.168.1.1", "100.64.0.1", "0.0.0.0", "fd00::1", "fe80::1", "::ffff:10.0.0.1"]) {
    assert.ok(isPrivateAddress(address), address);
  }
  for (const address of ["8.8.8.8", "172.32.0.1", "2606:4700::1111"]) assert.ok(!isPrivateAddress(address), address);
});

test("logs never contain URL credentials or query strings", async () => {
  logs.length = 0;
  await run({ url: `${base.replace("//", "//user:hunter2@")}/status/200?token=abc123` });
  assert.ok(logs.length > 0);
  assert.ok(!/hunter2|abc123/.test(logs.join("\n")), logs.join("\n"));
});

test("error signatures group the same failure and separate different ones", () => {
  const same = (a: string, b: string) => assert.equal(errorSignature(a), errorSignature(b));
  same("HTTP request timed out after 1500ms (api.x.dev:443)", "HTTP request timed out after 30000ms (api.x.dev:8443)");
  same("connect ECONNREFUSED 127.0.0.1:4999", "connect ECONNREFUSED ::1:4999");
  same("GET https://u:p@x.dev/a?b=1 failed", "GET https://x.dev/c failed");
  same("job 3f2b1c4d-0000-4000-8000-000000000001 failed", "job aaaaaaaa-0000-4000-8000-00000000000f failed");
  assert.notEqual(errorSignature("HTTP 401 from GET http://x.dev"), errorSignature("HTTP 500 from GET http://x.dev"));
  assert.notEqual(errorSignature("getaddrinfo ENOTFOUND a.dev"), errorSignature("getaddrinfo ENOTFOUND b.dev"));
});
