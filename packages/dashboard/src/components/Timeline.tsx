import type { Job, JobExecution, JobLog } from "@job-scheduler/shared/db";
import type { Jsonify } from "@job-scheduler/shared";
import { clock, duration, plural } from "../lib/format";
import { JobStatusLabel, Status, type Tone } from "./Status";

type Execution = Jsonify<JobExecution>;
type Log = Jsonify<JobLog>;

interface TimelineProps {
  job: Pick<Jsonify<Job>, "status" | "attemptCount" | "runAt" | "result">;
  executions: Execution[];
  logs: Log[];
  /** Evidence numbers by record ID, shown beside the record like a footnote. */
  citations?: Map<string, number>;
}

const TONES: Record<string, Tone> = { completed: "ok", failed: "bad", running: "info" };
const msBetween = (from: string | null, to: string | null) =>
  from && to ? Math.max(0, new Date(to).getTime() - new Date(from).getTime()) : null;

/** Every attempt in order, the waits between them, their logs and the final result. */
export function Timeline({ job, executions, logs, citations }: TimelineProps) {
  if (executions.length === 0) {
    return <p className="state">{job.status === "scheduled" ? "Waiting for its start time. No attempt yet." : "No attempt yet."}</p>;
  }
  const byExecution = groupLogs(logs);
  const first = executions[0]!;
  const last = executions.at(-1)!;
  return (
    <div className="timeline">
      <Rail executions={executions} />
      <p className="rail-caption">
        {plural(executions.length, "attempt")}
        {last.completedAt && ` over ${duration(msBetween(first.startedAt, last.completedAt))}`}, started {clock(first.startedAt)}
      </p>
      <ol>
        {executions.map((execution, i) => {
          const waited = i > 0 ? msBetween(executions[i - 1]!.completedAt, execution.startedAt) : null;
          return (
            <li key={execution.id}>
              {waited !== null && <p className="wait">waited {duration(waited)}</p>}
              <Attempt execution={execution} logs={byExecution.get(execution.id) ?? []} citations={citations} />
            </li>
          );
        })}
        <li className="timeline-end"><JobStatusLabel status={job.status} attempts={job.attemptCount} /></li>
      </ol>
      {job.status === "completed" && job.result !== null && <Json label="Result" value={job.result} />}
    </div>
  );
}

function groupLogs(logs: Log[]): Map<string | null, Log[]> {
  const groups = new Map<string | null, Log[]>();
  for (const log of logs) groups.set(log.executionId, [...(groups.get(log.executionId) ?? []), log]);
  return groups;
}

/** Attempts and waits side by side, each as wide as the time it took. */
function Rail({ executions }: { executions: Execution[] }) {
  return (
    <div className="rail" aria-hidden="true">
      {executions.map((e, i) => {
        const waited = i > 0 ? msBetween(executions[i - 1]!.completedAt, e.startedAt) : null;
        return (
          <span key={e.id} style={{ display: "contents" }}>
            {waited !== null && <span className="rail-wait" style={{ flexGrow: waited }} />}
            <span className={`rail-attempt is-${TONES[e.status] ?? "idle"}`} style={{ flexGrow: e.durationMs ?? 0 }} />
          </span>
        );
      })}
    </div>
  );
}

function Attempt({ execution: e, logs, citations }: { execution: Execution; logs: Log[]; citations?: Map<string, number> }) {
  const start = new Date(e.startedAt ?? 0).getTime();
  return (
    <article className={`attempt is-${TONES[e.status] ?? "idle"}`} aria-label={`Attempt ${e.attemptNumber}`}>
      <div id={`execution-${e.id}`} className="attempt-head" tabIndex={-1}>
        <Citation id={e.id} citations={citations} />
        <h3>Attempt {e.attemptNumber}</h3>
        {e.status === "completed" ? <Status tone="ok" shape="check">Completed</Status>
          : e.status === "running" ? <Status tone="info" shape="half">Running</Status>
          : <Status tone="bad" shape="cross">Failed</Status>}
        <span className="num attempt-time">{clock(e.startedAt)}, {e.status === "running" ? "in progress" : duration(e.durationMs)}</span>
      </div>
      {e.errorMessage && <p className="attempt-error">{e.errorMessage}</p>}
      <ol className="logs">
        {logs.map((log) => (
          <li key={log.id} id={`log-${log.id}`} className={`log is-${log.level}`} tabIndex={-1}>
            <Citation id={log.id} citations={citations} />
            <span className="log-time">+{duration(Math.max(0, new Date(log.loggedAt ?? 0).getTime() - start))}</span>
            <span className="log-level">{log.level}</span>
            <span className="log-text">
              {log.message}
              {hasContent(log.metadata) && <code className="log-data">{JSON.stringify(log.metadata)}</code>}
            </span>
          </li>
        ))}
      </ol>
    </article>
  );
}

function Citation({ id, citations }: { id: string; citations?: Map<string, number> }) {
  const n = citations?.get(id);
  if (n === undefined) return null;
  return <a className="cite" href={`#evidence-${n}`} aria-label={`Evidence ${n}`}>{n}</a>;
}

const hasContent = (value: unknown) => typeof value === "object" && value !== null && Object.keys(value).length > 0;

export function Json({ label, value }: { label: string; value: unknown }) {
  return (
    <figure className="json">
      <figcaption>{label}</figcaption>
      <pre tabIndex={0}>{JSON.stringify(value, null, 2)}</pre>
    </figure>
  );
}
