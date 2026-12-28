import type { FastifyBaseLogger } from "fastify";
import { and, desc, eq, lt, sql } from "drizzle-orm";
import type { AgentStatus, DiagnosisRunView, RuleBasedDiagnosis } from "@job-scheduler/shared";
import { diagnosisRuns, notify, type Db } from "@job-scheduler/shared/db";
import { HttpError, notFound } from "../errors";
import { loadFailure } from "./failure";
import { DEFAULT_LIMITS, runAgent, type AgentLimits } from "./loop";
import type { ChatModel } from "./model";
import { agentPrompt } from "./prompts";
import { ruleBasedDiagnosis } from "./rules";

const runColumns = {
  id: diagnosisRuns.id,
  dlqId: diagnosisRuns.dlqId,
  jobId: diagnosisRuns.jobId,
  status: diagnosisRuns.status,
  model: diagnosisRuns.model,
  promptVersion: diagnosisRuns.promptVersion,
  steps: diagnosisRuns.steps,
  output: diagnosisRuns.output,
  errorCode: diagnosisRuns.errorCode,
  errorMessage: diagnosisRuns.errorMessage,
  inputTokens: diagnosisRuns.inputTokens,
  outputTokens: diagnosisRuns.outputTokens,
  latencyMs: diagnosisRuns.latencyMs,
  createdAt: diagnosisRuns.createdAt,
  completedAt: diagnosisRuns.completedAt,
};

/** Starts agent runs in the background and stores what they did. */
export class DiagnosisService {
  private readonly active = new Set<Promise<void>>();

  constructor(
    private readonly db: Db,
    /** null when no API key is configured. */
    private readonly model: ChatModel | null,
    private readonly configuredModel: string,
    private readonly log: Pick<FastifyBaseLogger, "error" | "info">,
    private readonly limits: Partial<AgentLimits> = {}
  ) {}

  status(): AgentStatus {
    return {
      available: this.model !== null,
      model: this.model?.name ?? this.configuredModel,
      promptVersion: agentPrompt.version,
    };
  }

  async start(projectId: string, dlqId: string, userId: string): Promise<DiagnosisRunView> {
    const model = this.model;
    if (!model) {
      throw new HttpError(
        503,
        "model_unavailable",
        "No AI model is configured. Set GEMINI_API_KEY in .env and restart the API."
      );
    }
    const failure = await loadFailure(this.db, projectId, dlqId);
    if (!failure) throw notFound("Dead letter entry");

    const [run] = await this.db
      .insert(diagnosisRuns)
      .values({
        projectId,
        dlqId,
        jobId: failure.job.id,
        model: model.name,
        promptVersion: agentPrompt.version,
        requestedBy: userId,
      })
      // A partial unique index allows one running diagnosis per entry.
      .onConflictDoNothing()
      .returning(runColumns);
    if (!run) {
      const [existing] = await this.db
        .select(runColumns)
        .from(diagnosisRuns)
        .where(and(eq(diagnosisRuns.dlqId, dlqId), eq(diagnosisRuns.status, "running")));
      if (existing) return existing;
      throw new HttpError(409, "conflict", "Another diagnosis has just finished. Try again.");
    }

    const task = this.execute(model, projectId, run).finally(() => this.active.delete(task));
    this.active.add(task);
    return run;
  }

  private async execute(model: ChatModel, projectId: string, run: DiagnosisRunView): Promise<void> {
    const update = async (values: Partial<typeof diagnosisRuns.$inferInsert>) => {
      await this.db.update(diagnosisRuns).set(values).where(eq(diagnosisRuns.id, run.id));
      await notify(this.db, { type: "diagnosis.updated", projectId, dlqId: run.dlqId, jobId: run.jobId, runId: run.id });
    };
    try {
      const result = await runAgent({
        db: this.db,
        model,
        projectId,
        dlqId: run.dlqId,
        limits: this.limits,
        onStep: (steps) => update({ steps }),
      });
      await update({
        status: result.status,
        steps: result.steps,
        inputTokens: result.usage.inputTokens,
        outputTokens: result.usage.outputTokens,
        latencyMs: result.latencyMs,
        completedAt: new Date(),
        ...(result.status === "succeeded"
          ? { output: result.output }
          : { errorCode: result.errorCode, errorMessage: result.errorMessage }),
      });
      this.log.info({ runId: run.id, status: result.status, latencyMs: result.latencyMs }, "Diagnosis finished");
    } catch (err) {
      this.log.error({ err, runId: run.id }, "Diagnosis crashed");
      await update({
        status: "failed",
        errorCode: "internal_error",
        errorMessage: "The diagnosis stopped because of a server error",
        completedAt: new Date(),
      }).catch((e) => this.log.error({ err: e, runId: run.id }, "Could not record the failed diagnosis"));
    }
  }

  async list(dlqId: string): Promise<DiagnosisRunView[]> {
    return this.db
      .select(runColumns)
      .from(diagnosisRuns)
      .where(eq(diagnosisRuns.dlqId, dlqId))
      .orderBy(desc(diagnosisRuns.createdAt))
      .limit(20);
  }

  async get(runId: string): Promise<DiagnosisRunView> {
    const [run] = await this.db.select(runColumns).from(diagnosisRuns).where(eq(diagnosisRuns.id, runId));
    if (!run) throw notFound("Diagnosis");
    return run;
  }

  async ruleCheck(projectId: string, dlqId: string): Promise<RuleBasedDiagnosis> {
    const failure = await loadFailure(this.db, projectId, dlqId);
    if (!failure) throw notFound("Dead letter entry");
    return ruleBasedDiagnosis(this.db, failure);
  }

  /** Closes runs whose API process stopped half way, so a new one can start. */
  async failInterruptedRuns(): Promise<void> {
    const limitMs = (this.limits.maxDurationMs ?? DEFAULT_LIMITS.maxDurationMs) * 2;
    await this.db
      .update(diagnosisRuns)
      .set({
        status: "failed",
        errorCode: "interrupted",
        errorMessage: "The server restarted during this diagnosis",
        completedAt: sql`now()`,
      })
      .where(
        and(
          eq(diagnosisRuns.status, "running"),
          lt(diagnosisRuns.createdAt, sql`now() - make_interval(secs => ${limitMs / 1000})`)
        )
      );
  }

  async waitForIdle(): Promise<void> {
    await Promise.allSettled(this.active);
  }
}
