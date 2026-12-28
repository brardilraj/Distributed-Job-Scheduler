import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { GeminiModel } from "../packages/api/src/agent/gemini";
import { ModelError, type ModelRequest } from "../packages/api/src/agent/model";

// The adapter against recorded response shapes. No network, no key.
const realFetch = globalThis.fetch;
afterEach(() => void (globalThis.fetch = realFetch));

const request = (messages: ModelRequest["messages"]): ModelRequest => ({
  system: "You investigate.",
  messages,
  tools: [{ name: "get_job_logs", description: "Logs", parameters: { type: "object", properties: {} } }],
  allowedTools: ["get_job_logs"],
  signal: AbortSignal.timeout(5000),
});
function respond(status: number, body: object) {
  const sent: any[] = [];
  globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return sent;
}

test("requests and responses are translated, and thought signatures are sent back unchanged", async () => {
  const content = {
    role: "model",
    parts: [{ functionCall: { id: "c1", name: "get_job_logs", args: { attempt: 2 } }, thoughtSignature: "c2lnbmF0dXJl" }],
  };
  const sent = respond(200, {
    candidates: [{ content }],
    usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 8, thoughtsTokenCount: 30 },
  });
  const model = new GeminiModel("test-key", "gemini-3.8-flash");
  const user = { role: "user" as const, text: "Diagnose this" };
  const turn = await model.generate(request([user]));
  assert.deepEqual(turn.toolCalls, [{ id: "c1", name: "get_job_logs", args: { attempt: 2 } }]);
  assert.deepEqual(turn.usage, { inputTokens: 120, outputTokens: 38 }, "thinking tokens are counted");
  assert.equal(sent[0].toolConfig.functionCallingConfig.mode, "ANY");
  assert.deepEqual(sent[0].toolConfig.functionCallingConfig.allowedFunctionNames, ["get_job_logs"]);
  assert.equal(sent[0].generationConfig?.temperature, undefined);

  await model.generate(
    request([user, { role: "model", turn }, { role: "tool", results: [{ id: "c1", name: "get_job_logs", response: { ok: 1 } }] }])
  );
  assert.deepEqual(sent[1].contents[1], content);
  assert.deepEqual(sent[1].contents[2].parts, [{ functionResponse: { id: "c1", name: "get_job_logs", response: { ok: 1 } } }]);
});

test("API errors become clear codes, are not retried by the SDK, and never show the raw response", async () => {
  const cases: [number, object, string, boolean, number?][] = [
    [429, { error: { code: 429, message: "quota", details: [{ retryDelay: "7s" }] } }, "rate_limited", true, 7000],
    [503, { error: { code: 503, message: "overloaded" } }, "model_unavailable", true],
    [404, { error: { code: 404, message: "no such model" } }, "model_rejected", false],
    [403, { error: { code: 403, message: "denied" } }, "model_auth", false],
    [400, { error: { code: 400, message: "API key not valid. internal-detail" } }, "model_auth", false],
  ];
  for (const [status, body, code, retryable, retryAfterMs] of cases) {
    const sent = respond(status, body);
    await assert.rejects(new GeminiModel("test-key", "m").generate(request([{ role: "user", text: "x" }])), (err) => {
      assert.ok(err instanceof ModelError);
      assert.deepEqual([err.code, err.retryable, err.retryAfterMs], [code, retryable, retryAfterMs], `HTTP ${status}`);
      assert.ok(!err.message.includes("internal-detail"));
      return true;
    });
    assert.equal(sent.length, 1, `HTTP ${status} was sent once`);
  }
});
