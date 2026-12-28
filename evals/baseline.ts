/**
 * The project's original approach: one prompt with the error, the stack and the
 * raw payload, and one answer. The prompt text and its inputs are unchanged from
 * the first version of aiService.ts. Two things differ, so that the comparison
 * is fair and can be scored: it uses the same model as the agent, and it hands
 * in its answer through the same schema instead of as free text.
 */
import type { z } from "zod/v4";
import type { ChatModel } from "../packages/api/src/agent/model";
import { diagnosisSchema, SUBMIT_TOOL, toJsonSchema } from "../packages/api/src/agent/output";
import type { BaselineAnswer, EvalCase } from "./types";

export const BASELINE_VERSION = "original-v1";
/** Includes waiting for the rate limiter and for provider outages. The answer itself gets the agent's time limit. */
export const MAX_RUN_MS = 1_800_000;
const schema: z.ZodType<BaselineAnswer> = diagnosisSchema.omit({ evidence: true });

export function baselinePrompt(c: EvalCase): string {
  const last = c.attempts.at(-1)!;
  return `You are a senior backend engineer analyzing a failed background job.

Job Name: ${c.job.name}
Attempts Made: ${c.attempts.length}
Error: ${last.error}

Stack Trace:
${(last.stack ?? "").slice(0, 2000)}

Payload (truncated):
${JSON.stringify(c.job.payload).slice(0, 500)}

Please provide a concise technical analysis (3-5 sentences) covering:
1. Root cause of the failure
2. Whether this looks like a transient or permanent error
3. Recommended remediation steps

Be specific and actionable. No generic advice.`;
}

export async function runBaseline(
  c: EvalCase,
  model: ChatModel
): Promise<{ answer: BaselineAnswer | null; error?: string }> {
  const turn = await model.generate({
    system: "",
    messages: [{ role: "user", text: baselinePrompt(c) }],
    tools: [{ name: SUBMIT_TOOL, description: "Hand in the analysis.", parameters: toJsonSchema(schema) }],
    allowedTools: [SUBMIT_TOOL],
    signal: AbortSignal.timeout(MAX_RUN_MS),
  });
  const parsed = schema.safeParse(turn.toolCalls.find((t) => t.name === SUBMIT_TOOL)?.args);
  return parsed.success ? { answer: parsed.data } : { answer: null, error: "invalid_output" };
}
