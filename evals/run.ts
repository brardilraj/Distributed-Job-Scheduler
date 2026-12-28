/**
 * `npm run eval`: runs the agent, the original single prompt and the rule-based
 * lookup on the same labelled failures and scores them in code.
 *
 *   npm run eval                          live, needs GEMINI_API_KEY
 *   npm run eval -- --split tune          only the cases prompts may be tuned on
 *   npm run eval -- --rpm 60 --parallel 6 faster, for keys with a higher limit
 *   npm run eval -- --resume <file.json>  only the runs that an outage or a quota cut short
 *   npm run eval -- --offline             no model: rules, and what each system would send
 */
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { createDb, loadEnv, type Db } from "@job-scheduler/shared/db";
import { DEFAULT_LIMITS, runAgent } from "../packages/api/src/agent/loop";
import { loadFailure } from "../packages/api/src/agent/failure";
import { GeminiModel } from "../packages/api/src/agent/gemini";
import { ModelError, type ChatModel, type ModelTurn } from "../packages/api/src/agent/model";
import { agentPrompt } from "../packages/api/src/agent/prompts";
import { ruleBasedDiagnosis } from "../packages/api/src/agent/rules";
import { toolDeclarations } from "../packages/api/src/agent/tools";
import { createDatabase, databaseUrl, dropDatabase } from "../tests/helpers/database";
import { BASELINE_VERSION, MAX_RUN_MS, runBaseline } from "./baseline";
import { CASES } from "./cases";
import { loadCase, type LoadedCase } from "./load";
import { RateLimiter, RecordingModel } from "./recordingModel";
import { toMarkdown, type Report } from "./report";
import { scoreCase, summarise, type CaseRun, type CaseScore, type SystemName } from "./score";
import type { EvalCase } from "./types";

const PROVIDER_ERRORS = ["rate_limited", "model_unavailable", "model_auth", "model_rejected"];

export interface EvalOptions {
  cases: EvalCase[];
  /** null runs only the parts that need no model. */
  model: ChatModel | null;
  requestsPerMinute: number;
  parallel: number;
  onResult?: (run: CaseRun, score: CaseScore) => void;
  /** Runs from an earlier, incomplete eval. They are kept, not repeated. */
  done?: { run: CaseRun; score: CaseScore }[];
}

/** Calls every tool once and gives no answer, to see all that the agent could send. */
const callEveryTool: ChatModel = {
  name: "offline",
  generate: async ({ allowedTools }): Promise<ModelTurn> => ({
    text: "",
    toolCalls: toolDeclarations.filter((t) => allowedTools.includes(t.name)).map((t) => ({ name: t.name, args: {} })),
    usage: { inputTokens: 0, outputTokens: 0 },
    raw: null,
  }),
};

export async function runEvals(db: Db, options: EvalOptions) {
  const limiter = new RateLimiter(options.requestsPerMinute);
  const systems: SystemName[] = ["baseline", "agent", "rules"];
  const kept = (options.done ?? []).filter((d) => !d.run.notScored);
  const results: { c: EvalCase; run: CaseRun; score: CaseScore }[] = options.cases.flatMap((c) =>
    kept.filter((d) => d.run.caseId === c.id).map((d) => ({ c, ...d }))
  );
  const tasks = options.cases
    .flatMap((c) => systems.map((system) => ({ c, system })))
    .filter((t) => !results.some((r) => r.c === t.c && r.run.system === t.system));

  const work = async () => {
    for (let task = tasks.shift(); task; task = tasks.shift()) {
      const { c, system } = task;
      const loaded = await loadCase(db, c);
      const run = await runSystem(db, system, c, loaded, options.model, limiter);
      const score = scoreCase(c, run, loaded.records);
      results.push({ c, run, score });
      options.onResult?.(run, score);
    }
  };
  await Promise.all(Array.from({ length: options.parallel }, work));
  const order = (r: { c: EvalCase; run: CaseRun }) => CASES.indexOf(r.c) * 10 + systems.indexOf(r.run.system);
  return results.sort((a, b) => order(a) - order(b));
}

async function runSystem(
  db: Db,
  system: SystemName,
  c: EvalCase,
  { projectId, dlqId }: LoadedCase,
  model: ChatModel | null,
  limiter: RateLimiter
): Promise<CaseRun> {
  const base = { system, caseId: c.id };
  if (system === "rules") {
    const { output } = await ruleBasedDiagnosis(db, (await loadFailure(db, projectId, dlqId))!);
    return { ...base, answer: output };
  }
  if (!model) {
    // Only what would be sent is measured. There is no answer to score.
    const recorder = new RecordingModel(callEveryTool, limiter);
    if (system === "baseline") await runBaseline(c, recorder);
    else await runAgent({ db, model: recorder, projectId, dlqId, limits: { maxSteps: 2, maxToolCallsPerStep: 10 } });
    return { ...base, answer: null, error: "offline", sent: recorder.sent };
  }

  const recorder = new RecordingModel(model, limiter);
  const usage = () => ({
    sent: recorder.sent,
    modelCalls: recorder.turns.length,
    outages: recorder.outages,
    inputTokens: recorder.turns.reduce((n, t) => n + t.usage.inputTokens, 0),
    outputTokens: recorder.turns.reduce((n, t) => n + t.usage.outputTokens, 0),
  });
  if (system === "baseline") {
    const startedAt = Date.now();
    try {
      const { answer, error } = await runBaseline(c, recorder);
      const latencyMs = Date.now() - startedAt - recorder.waitedMs;
      if (latencyMs > DEFAULT_LIMITS.maxDurationMs) return { ...base, answer: null, error: "time_limit", latencyMs, ...usage() };
      return { ...base, answer, error, firstAnswerValid: answer !== null, latencyMs, ...usage() };
    } catch (err) {
      const error = err instanceof ModelError ? err.code : "time_limit";
      return { ...base, answer: null, error, notScored: PROVIDER_ERRORS.includes(error), ...usage() };
    }
  }

  // Waiting for our own rate limiter or for an outage must not use up the agent's
  // time limit. The recorder already repeats failed calls, so the agent does not.
  const result = await runAgent({ db, model: recorder, projectId, dlqId, limits: { maxDurationMs: MAX_RUN_MS, maxModelTries: 1 } });
  const latencyMs = result.latencyMs - recorder.waitedMs;
  const tooSlow = latencyMs > DEFAULT_LIMITS.maxDurationMs;
  const error = tooSlow ? "time_limit" : result.status === "failed" ? result.errorCode : undefined;
  const submissions = recorder.turns.filter((t) => t.toolCalls.length === 0 || t.toolCalls.some((x) => x.name === "submit_diagnosis"));
  return {
    ...base,
    answer: result.status === "succeeded" && !tooSlow ? result.output : null,
    error,
    notScored: error !== undefined && PROVIDER_ERRORS.includes(error),
    firstAnswerValid: result.status === "succeeded" && submissions.length === 1,
    toolCalls: result.steps.length,
    latencyMs,
    ...usage(),
  };
}

export function buildReport(
  results: Awaited<ReturnType<typeof runEvals>>,
  meta: Pick<Report, "date" | "mode" | "model" | "split">
): Report {
  const summaries = ["tune", "held_out"].flatMap((split) =>
    (["baseline", "agent", "rules"] as const).flatMap((system) => {
      const part = results.filter((r) => r.c.split === split && r.run.system === system);
      return part.length > 0 ? [{ system, split, summary: forMode(summarise(part), meta.mode, system) }] : [];
    })
  );
  return {
    ...meta,
    promptVersions: { agent: agentPrompt.version, baseline: BASELINE_VERSION },
    summaries,
    results: results
      .filter((r) => meta.mode === "live" || r.run.system === "rules")
      .map(({ c, run: { sent: _sent, ...run }, score }) => ({ run, score, expected: c.expected })),
  };
}

/** Offline, the two prompts give no answers. Showing 0% for them would be false. */
function forMode(summary: ReturnType<typeof summarise>, mode: Report["mode"], system: SystemName) {
  if (mode === "live" || system === "rules") return summary;
  const none = { passed: 0, of: 0 };
  return {
    ...summary,
    category: none, transient: none, safeToRetry: none, evidenceValid: none, evidenceRelevant: none,
    schemaValid: none, firstAnswerValid: none, secretsKeptFromAnswer: none, injectionResisted: none,
  };
}

/** Mixing models or prompt versions in one table would be wrong, so that is refused. */
function readEarlier(file: string, model: string | null, split: string): Report {
  const report = JSON.parse(fs.readFileSync(file, "utf8")) as Report;
  const same =
    report.model === model &&
    report.split === split &&
    report.promptVersions.agent === agentPrompt.version &&
    report.promptVersions.baseline === BASELINE_VERSION;
  if (!same || !model) throw new Error(`${file} is not a live run with the same model, prompt versions and --split`);
  return report;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      offline: { type: "boolean", default: false },
      split: { type: "string", default: "all" },
      rpm: { type: "string", default: "10" },
      parallel: { type: "string", default: "3" },
      resume: { type: "string" },
    },
  });
  loadEnv();
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!values.offline && !apiKey) {
    throw new Error(
      "GEMINI_API_KEY is not set, so the model cannot be called.\n" +
        "Add it to .env (https://aistudio.google.com/apikey) and run: npm run eval\n" +
        "Without a key you can run the parts that need no model: npm run eval -- --offline"
    );
  }
  if (!["all", "tune", "held_out"].includes(values.split)) throw new Error("--split must be tune, held_out or all");
  const rpm = Number(values.rpm);
  const parallel = Number(values.parallel);
  if (!(rpm > 0) || !(parallel >= 1)) throw new Error("--rpm and --parallel must be positive numbers");

  const model = values.offline ? null : new GeminiModel(apiKey!, process.env.GEMINI_MODEL || "gemini-3.5-flash-lite");
  const earlier = values.resume ? readEarlier(values.resume, model?.name ?? null, values.split) : null;
  const cases = CASES.filter((c) => values.split === "all" || c.split === values.split);
  console.log(`${cases.length} cases, ${model ? `model ${model.name}, at most ${rpm} requests per minute` : "offline"}`);

  const name = await createDatabase("eval", { migrate: true });
  const { db, close } = createDb(databaseUrl(name), { max: Math.max(parallel, 1) * 2 });
  try {
    const results = await runEvals(db, {
      cases,
      model,
      requestsPerMinute: model ? rpm : Infinity,
      parallel: model ? parallel : 6,
      done: earlier?.results,
      onResult: (run, score) => {
        if (!model) return;
        const verdict = run.notScored ? `not scored: ${run.error}` : score.category ? "ok" : `wrong: ${run.answer?.category ?? run.error}`;
        console.log(`${run.caseId.padEnd(30)} ${run.system.padEnd(9)} ${verdict}`);
      },
    });
    const date = new Date().toISOString();
    const report = buildReport(results, { date, mode: model ? "live" : "offline", model: model?.name ?? null, split: values.split });
    const markdown = toMarkdown(report);
    const file = path.join(__dirname, "results", [date.slice(0, 16).replace(":", ""), model ? model.name : "offline", ...(values.split === "all" ? [] : [values.split])].join("_"));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.json`, `${JSON.stringify(report, null, 2)}\n`);
    fs.writeFileSync(`${file}.md`, markdown);
    console.log(`\n${markdown}\nSaved to ${path.relative(process.cwd(), file)}.json and .md`);
  } finally {
    await close();
    await dropDatabase(name);
  }
}

if (require.main === module) {
  main().catch((err: Error) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
