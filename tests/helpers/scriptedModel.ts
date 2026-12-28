import type { ChatModel, ModelRequest, ModelTurn, ToolCall } from "../../packages/api/src/agent/model";

type Step = (request: ModelRequest) => Partial<ModelTurn> | Promise<Partial<ModelTurn>>;

/** A model that follows a script. The last step repeats if the loop asks for more. */
export class ScriptedModel implements ChatModel {
  readonly name = "scripted-model";
  /** Everything the agent sent, copied at the time of the call. */
  readonly requests: Omit<ModelRequest, "signal">[] = [];

  constructor(private readonly script: Step[]) {}

  async generate(request: ModelRequest): Promise<ModelTurn> {
    const { signal: _signal, ...rest } = request;
    this.requests.push(structuredClone(rest));
    const step = this.script[Math.min(this.requests.length, this.script.length) - 1]!;
    return { text: "", toolCalls: [], usage: { inputTokens: 100, outputTokens: 10 }, raw: null, ...(await step(request)) };
  }

  /** All text that reached the model. */
  get sent(): string {
    return JSON.stringify(this.requests);
  }
}

export const call = (name: string, args: Record<string, unknown> = {}): ToolCall => ({ id: `call-${name}`, name, args });
export const calls = (...toolCalls: ToolCall[]): Step => () => ({ toolCalls });

/** The references in the tool results so far, in order. */
export function refsIn(request: Pick<ModelRequest, "messages">, type: "log" | "exec" | "job"): string[] {
  const results = JSON.stringify(request.messages.filter((m) => m.role === "tool"));
  return [...new Set(results.match(new RegExp(`\\b${type}_[0-9a-f]{8,32}\\b`, "g")) ?? [])];
}

export const diagnosis = (refs: string[], values: Record<string, unknown> = {}) => ({
  rootCause: "The partner service refused the connection on port 4999.",
  category: "connection",
  isTransient: true,
  confidence: 0.8,
  evidence: refs.map((ref) => ({ ref, detail: "Shows the refused connection" })),
  recommendedActions: ["Check that the partner service is listening on port 4999"],
  safeToRetry: true,
  ...values,
});
/** Cites the first execution the agent fetched. */
export const submit = (values: Record<string, unknown> = {}): Step => (request) => ({
  toolCalls: [call("submit_diagnosis", diagnosis(refsIn(request, "exec").slice(0, 1), values))],
});
