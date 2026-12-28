import type { Diagnosis, DiagnosisStep, ResolvedEvidence } from "@job-scheduler/shared";
import type { Db } from "@job-scheduler/shared/db";
import { EvidenceLedger } from "./evidence";
import { failureSummary, loadFailure } from "./failure";
import { ModelError, type ChatModel, type Message, type ModelErrorCode, type ModelRequest, type ModelTurn, type TokenUsage, type ToolResult } from "./model";
import { SUBMIT_TOOL, submitDeclaration, validateDiagnosis } from "./output";
import { agentPrompt } from "./prompts";
import { Redactor } from "./redact";
import { runTool, toolDeclarations } from "./tools";

export interface AgentLimits {
  /** Model calls, not counting one repair of an invalid answer. */
  maxSteps: number;
  maxToolCallsPerStep: number;
  /** Input and output tokens of all calls together. */
  maxTotalTokens: number;
  maxDurationMs: number;
  /** Tries per model call when the provider is busy. */
  maxModelTries: number;
  retryBaseMs: number;
}

export const DEFAULT_LIMITS: AgentLimits = {
  maxSteps: 8,
  maxToolCallsPerStep: 4,
  maxTotalTokens: 60_000,
  maxDurationMs: 60_000,
  maxModelTries: 4,
  retryBaseMs: 1000,
};

export type AgentErrorCode = ModelErrorCode | "time_limit" | "token_limit" | "step_limit" | "invalid_output" | "not_found";

export type AgentResult = {
  steps: DiagnosisStep[];
  usage: TokenUsage;
  latencyMs: number;
} & (
  | { status: "succeeded"; output: Diagnosis<ResolvedEvidence> }
  | { status: "failed"; errorCode: AgentErrorCode; errorMessage: string }
);

export interface AgentOptions {
  db: Db;
  model: ChatModel;
  /** Set by the server from the signed-in user's access. The model cannot see or change it. */
  projectId: string;
  dlqId: string;
  limits?: Partial<AgentLimits>;
  /** Called after each tool call, to show progress. */
  onStep?: (steps: DiagnosisStep[]) => Promise<void>;
}

class AgentFailure extends Error {
  constructor(readonly code: AgentErrorCode, message: string) {
    super(message);
  }
}

/**
 * Investigates one dead letter entry. The loop:
 *
 *   summary -> model -> tools -> model -> ... -> submit_diagnosis -> validation
 *
 * Every turn is a tool call. The run ends when `submit_diagnosis` passes
 * validation, or when a limit is reached. An invalid answer is sent back once
 * with the list of problems.
 */
export async function runAgent(options: AgentOptions): Promise<AgentResult> {
  const limits = { ...DEFAULT_LIMITS, ...options.limits };
  const startedAt = Date.now();
  const steps: DiagnosisStep[] = [];
  const usage: TokenUsage = { inputTokens: 0, outputTokens: 0 };
  const stats = () => ({ steps, usage, latencyMs: Date.now() - startedAt });
  const signal = AbortSignal.timeout(limits.maxDurationMs);

  try {
    const output = await investigate(options, limits, signal, steps, usage);
    return { status: "succeeded", output, ...stats() };
  } catch (err) {
    const failed = (errorCode: AgentErrorCode, errorMessage: string): AgentResult => ({
      status: "failed",
      errorCode,
      errorMessage,
      ...stats(),
    });
    if (err instanceof AgentFailure) return failed(err.code, err.message);
    if (err instanceof ModelError) return failed(err.code, err.message);
    if (signal.aborted) return failed("time_limit", `Stopped after ${limits.maxDurationMs / 1000} seconds without an answer`);
    throw err; // a bug or a database problem, not something to hide
  }
}

async function investigate(
  { db, model, projectId, dlqId, onStep }: AgentOptions,
  limits: AgentLimits,
  signal: AbortSignal,
  steps: DiagnosisStep[],
  usage: TokenUsage
): Promise<Diagnosis<ResolvedEvidence>> {
  const failure = await loadFailure(db, projectId, dlqId);
  if (!failure) throw new AgentFailure("not_found", "The dead letter entry does not exist");

  const redactor = new Redactor(failure.job.payload);
  const ledger = new EvidenceLedger();
  const messages: Message[] = [{ role: "user", text: failureSummary(failure, redactor) }];
  const tools = [...toolDeclarations, submitDeclaration];
  let repairing = false;

  for (let step = 1; step <= limits.maxSteps + (repairing ? 1 : 0); step++) {
    const spent = usage.inputTokens + usage.outputTokens;
    if (spent >= limits.maxTotalTokens) {
      throw new AgentFailure("token_limit", `Stopped after using ${spent} tokens`);
    }
    // Near a limit, only the final answer is allowed, so a run ends with a
    // diagnosis based on what was found instead of ending with nothing.
    const mustFinish = repairing || step >= limits.maxSteps || spent > limits.maxTotalTokens * 0.75;

    const turn = await callWithRetry(
      model,
      { system: agentPrompt.system, messages, tools, allowedTools: mustFinish ? [SUBMIT_TOOL] : tools.map((t) => t.name), signal },
      limits
    );
    usage.inputTokens += turn.usage.inputTokens;
    usage.outputTokens += turn.usage.outputTokens;
    messages.push({ role: "model", turn });

    const submission = turn.toolCalls.find((c) => c.name === SUBMIT_TOOL);
    if (submission || turn.toolCalls.length === 0) {
      const result = submission
        ? validateDiagnosis(submission.args, ledger)
        : { ok: false as const, problems: [`No tool was called. Call ${SUBMIT_TOOL}.`] };
      if (result.ok) return redactor.deep(result.diagnosis);
      if (repairing) {
        throw new AgentFailure("invalid_output", `The answer was still invalid after one repair: ${result.problems.join("; ")}`);
      }
      repairing = true;
      const problem = { error: "The diagnosis was rejected. Fix these problems and submit it again.", problems: result.problems };
      messages.push(
        submission
          ? { role: "tool", results: turn.toolCalls.map((c) => ({ id: c.id, name: c.name, response: problem })) }
          : { role: "user", text: result.problems.join("\n") }
      );
      continue;
    }

    const results: ToolResult[] = [];
    for (const [index, call] of turn.toolCalls.entries()) {
      signal.throwIfAborted();
      if (index >= limits.maxToolCallsPerStep) {
        const error = `Only ${limits.maxToolCallsPerStep} tool calls are allowed per turn`;
        results.push({ id: call.id, name: call.name, response: { error } });
        continue;
      }
      const toolStart = Date.now();
      const run = await runTool(call.name, call.args, { db, failure, ledger, redactor });
      results.push({ id: call.id, name: call.name, response: run.response });
      steps.push({
        step,
        tool: call.name,
        args: redactor.deep(call.args),
        ok: run.ok,
        summary: run.summary,
        durationMs: Date.now() - toolStart,
      });
      await onStep?.(steps);
    }
    messages.push({ role: "tool", results });
  }
  throw new AgentFailure("step_limit", `No diagnosis after ${limits.maxSteps} steps`);
}

/** Retries a busy or unreachable model with growing, randomised waits. */
async function callWithRetry(model: ChatModel, request: ModelRequest, limits: AgentLimits): Promise<ModelTurn> {
  const deadline = Date.now() + limits.maxDurationMs;
  for (let attempt = 1; ; attempt++) {
    request.signal.throwIfAborted();
    try {
      return await model.generate(request);
    } catch (err) {
      if (!(err instanceof ModelError) || !err.retryable || attempt >= limits.maxModelTries) throw err;
      const backoff = limits.retryBaseMs * 2 ** (attempt - 1) * (0.5 + Math.random() * 0.5);
      const wait = Math.max(backoff, err.retryAfterMs ?? 0);
      // A daily quota can ask for a wait of hours. Report it instead of hanging.
      if (Date.now() + wait > deadline) throw err;
      await sleep(wait, request.signal);
    }
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
