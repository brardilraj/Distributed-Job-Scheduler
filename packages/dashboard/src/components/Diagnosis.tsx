import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import type {
  AgentStatus,
  Diagnosis as DiagnosisOutput,
  DiagnosisRunView,
  DiagnosisStep,
  FailureCategory,
  Jsonify,
  ResolvedEvidence,
  RuleBasedDiagnosis,
} from "@job-scheduler/shared";
import { api } from "../api/client";
import { ago, count, duration, plural } from "../lib/format";
import { useAction, useNow, type ApiState } from "../lib/hooks";
import { useProject } from "../lib/session";
import { ErrorNotice, Loading } from "./States";
import { Status } from "./Status";

export type Run = Jsonify<DiagnosisRunView>;

export const CATEGORY_NAMES: Record<FailureCategory, string> = {
  timeout: "Timeout",
  connection: "Connection",
  dns: "DNS",
  auth: "Authentication",
  remote_server_error: "Remote server error",
  invalid_payload: "Invalid payload",
  missing_handler: "Missing handler",
  worker_crash: "Worker crash",
  unknown: "Unknown",
};

const TOOL_NAMES: Record<string, string> = {
  get_job_details: "Read the job and its queue",
  get_execution_history: "Read the attempts",
  get_job_logs: "Read the logs",
  get_worker_health: "Checked the worker's health",
  find_similar_failures: "Looked for similar failures",
  get_queue_stats: "Checked the queue",
};

interface Props {
  dlqId: string;
  jobId: string;
  runs: ApiState<Run[]>;
  agent: ApiState<Jsonify<AgentStatus>>;
  /** The run on screen, and how to choose another one. null means the latest. */
  run: Run | undefined;
  onSelect: (runId: string | null) => void;
}

/** Starts the agent, shows its steps while it works, and then its answer. */
export function DiagnosisPanel({ dlqId, jobId, runs, agent, run, onSelect }: Props) {
  const { canEdit } = useProject();
  const [rules, setRules] = useState<RuleBasedDiagnosis | null>(null);
  const start = useAction();
  const check = useAction();

  if (!runs.data || !agent.data) {
    return runs.error || agent.error ? <ErrorNotice error={runs.error ?? agent.error} onRetry={runs.reload} /> : <Loading what="earlier diagnoses" />;
  }
  const running = runs.data[0]?.status === "running";

  const diagnose = () =>
    start.run(async () => {
      onSelect(null);
      await api("POST", `/api/dlq/${dlqId}/diagnose`);
      runs.reload();
    });
  const ruleCheck = () => check.run(async () => setRules(await api("GET", `/api/dlq/${dlqId}/rule-check`)));

  return (
    <div className="diagnosis">
      {!run && (
        <p className="lede">
          {agent.data.available
            ? "The agent reads this job's attempts, logs, worker and similar failures, then explains what went wrong. It can only read. Secrets are removed before anything is sent to the model."
            : "AI diagnosis is off because no model is configured. Set GEMINI_API_KEY in .env and restart the API. The rule-based check below works without a model."}
        </p>
      )}
      <div className="actions">
        {canEdit && agent.data.available && (
          <button className={run ? "button" : "button is-primary"} onClick={diagnose} disabled={running || start.busy}>
            {running ? "Diagnosing…" : run ? "Diagnose again" : "Diagnose"}
          </button>
        )}
        {!rules && <button className="button" onClick={ruleCheck} disabled={check.busy}>Rule-based check</button>}
      </div>
      <ErrorNotice error={start.error ?? check.error} />

      {run && <RunView run={run} jobId={jobId} />}
      {rules && <RuleView result={rules} jobId={jobId} />}

      {runs.data.length > 1 && (
        <details className="more">
          <summary>{plural(runs.data.length, "diagnosis", "diagnoses")} of this job</summary>
          <ul className="run-list">
            {runs.data.map((r) => (
              <li key={r.id}>
                <button className="text-button" aria-current={r.id === run?.id} onClick={() => onSelect(r.id)}>
                  {ago(r.createdAt)}: {r.output ? CATEGORY_NAMES[r.output.category] : r.status === "running" ? "running" : "failed"}
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function RunView({ run, jobId }: { run: Run; jobId: string }) {
  const running = run.status === "running";
  const tokens = (run.inputTokens ?? 0) + (run.outputTokens ?? 0);
  return (
    <article className="result" aria-label="AI diagnosis" aria-busy={running}>
      <p className="result-source"><b>AI diagnosis</b> {running ? "in progress" : ago(run.createdAt)}</p>
      {run.output && <Answer output={run.output} jobId={jobId} />}
      {run.status === "failed" && (
        <div className="notice is-bad" role="alert">
          <span>The agent did not finish: {run.errorMessage ?? "unknown error"}. Nothing was guessed in its place.</span>
        </div>
      )}
      {running ? (
        <Steps steps={run.steps} since={run.createdAt} />
      ) : (
        run.steps.length > 0 && (
          <details className="more">
            <summary>How the agent got here: {plural(run.steps.length, "step")}</summary>
            <Steps steps={run.steps} />
          </details>
        )
      )}
      {!running && (
        <p className="fine-print">
          {run.model}, prompt {run.promptVersion}
          {run.latencyMs !== null && `, ${duration(run.latencyMs)}`}
          {tokens > 0 && `, ${count(tokens)} tokens`}
        </p>
      )}
    </article>
  );
}

function Steps({ steps, since }: { steps: DiagnosisStep[]; since?: string | null }) {
  const now = useNow(1000);
  return (
    <ol className="steps" aria-live="polite">
      {steps.map((step, i) => (
        <li key={i} className={step.ok ? "" : "is-bad"}>
          <span className="step-name">{TOOL_NAMES[step.tool] ?? step.tool}</span>
          <span className="step-summary">{step.summary}</span>
        </li>
      ))}
      {since && (
        <li className="is-working">
          <span className="step-name">{steps.length === 0 ? "Reading the failure summary" : "Thinking about what it found"}</span>
          <span className="step-summary num">{duration(Math.max(0, now - new Date(since).getTime()))}</span>
        </li>
      )}
    </ol>
  );
}

type AnyOutput = Omit<DiagnosisOutput<ResolvedEvidence>, "confidence"> & { confidence?: number };

function Answer({ output, jobId }: { output: AnyOutput; jobId: string }) {
  const isRule = output.confidence === undefined;
  return (
    <>
      <p className="category">{CATEGORY_NAMES[output.category]}</p>
      <p className="root-cause">{output.rootCause}</p>
      <dl className="verdicts">
        {output.confidence !== undefined && (
          <div>
            <dt>Confidence</dt>
            <dd>
              <span className="num">{Math.round(output.confidence * 100)}%</span>
              <span className="meter" aria-hidden="true"><i style={{ width: `${output.confidence * 100}%` }} /></span>
            </dd>
          </div>
        )}
        <div>
          <dt>Kind</dt>
          <dd>{output.isTransient ? "Transient, may pass by itself" : "Permanent, needs a change"}</dd>
        </div>
        {!isRule && (
          <div>
            <dt>Retry now</dt>
            <dd>
              {output.safeToRetry ? <Status tone="ok" shape="check">Looks safe</Status> : <Status tone="warn" shape="alert">Not advised</Status>}
            </dd>
          </div>
        )}
      </dl>
      <h3>Evidence</h3>
      {output.evidence.length === 0 ? (
        <p>None. The records do not show a cause.</p>
      ) : (
        <ol className="evidence">
          {output.evidence.map((e, i) => (
            <li key={`${e.id}-${i}`} id={isRule ? undefined : `evidence-${i + 1}`} tabIndex={-1}>
              <EvidenceLink evidence={e} jobId={jobId}>{isRule ? "" : <span className="cite">{i + 1}</span>}</EvidenceLink>
              <span>{e.detail}</span>
            </li>
          ))}
        </ol>
      )}
      <h3>Recommended actions</h3>
      <ol className="recommended">
        {output.recommendedActions.map((action) => <li key={action}>{action}</li>)}
      </ol>
    </>
  );
}

const KIND = { log: "log line", execution: "attempt", job: "job" } as const;

/** Links to the exact record: on this page for this job, on the job page for others. */
function EvidenceLink({ evidence: e, jobId, children }: { evidence: ResolvedEvidence; jobId: string; children: ReactNode }) {
  const hash = `#${e.type}-${e.id}`;
  const here = e.jobId === jobId;
  const label = here ? KIND[e.type] : e.type === "job" ? "another job" : `${KIND[e.type]} of another job`;
  return (
    <Link className="evidence-link" to={here ? hash : `/jobs/${e.jobId}${e.type === "job" ? "" : hash}`}>
      {children}
      <span>{label}</span>
    </Link>
  );
}

function RuleView({ result, jobId }: { result: RuleBasedDiagnosis; jobId: string }) {
  return (
    <article className="result is-rule" aria-label="Rule-based check">
      <p className="result-source"><b>Rule-based, not AI</b> matched the rule “{result.matchedRule}”</p>
      <Answer output={result.output} jobId={jobId} />
      <p className="fine-print">A pattern match on the final error message. It did not read logs or attempts, and it is not stored.</p>
    </article>
  );
}
