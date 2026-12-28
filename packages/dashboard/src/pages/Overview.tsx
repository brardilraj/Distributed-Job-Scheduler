import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import type { Jsonify, Overview as OverviewData, StuckJob } from "@job-scheduler/shared";
import { PageHead, Section } from "../components/Section";
import { ErrorNotice, Loading } from "../components/States";
import { JobStatusLabel, Status } from "../components/Status";
import { ThroughputChart } from "../components/ThroughputChart";
import { ago, count, duration, plural } from "../lib/format";
import { useApi, useNow } from "../lib/hooks";
import { useProject } from "../lib/session";

export default function Overview() {
  const { id } = useProject();
  const { data, error, reload } = useApi<OverviewData>(`/api/projects/${id}/overview`, () => true);
  const now = useNow();
  if (!data) return error ? <ErrorNotice error={error} onRetry={reload} /> : <Loading what="the overview" />;
  const { totals, window: day, workers } = data;

  return (
    <>
      <PageHead title="Overview" documentTitle="Overview" meta={`The last ${data.windowHours} hours`} />
      <ErrorNotice error={error} onRetry={reload} />
      <Section title="Needs attention"><Attention data={data} now={now} /></Section>

      <dl className="totals" aria-label="Totals">
        <Total label="Waiting" value={count(totals.queued + totals.scheduled)} to="/jobs?status=queued,scheduled" />
        <Total label="Active" value={count(totals.claimed + totals.running)} to="/jobs?status=claimed,running" />
        <Total label={`Completed in ${data.windowHours} h`} value={count(day.completed)} to="/jobs?status=completed" />
        <Total label={`Failed in ${data.windowHours} h`} value={count(day.failed)} to="/jobs?status=failed,dead" />
        <Total label="Median duration" value={duration(day.p50Ms)} to="/analytics" />
        <Total label="Workers online" value={`${workers.online}`} note={workers.online > 0 ? `${workers.busySlots} of ${workers.totalSlots} slots busy` : undefined} to="/workers" />
      </dl>

      <div className="split">
        <Section title="Finished jobs"><ThroughputChart points={data.throughput} /></Section>
        <Section title="Recent jobs" aside={<Link to="/jobs">All jobs</Link>}>
          {data.recentJobs.length === 0 ? <p className="state">No jobs yet.</p> : (
            <ul className="rows">
              {data.recentJobs.map((j) => (
                <li key={j.id}>
                  <JobStatusLabel status={j.status} attempts={j.attemptCount} />
                  <Link className="row-link" to={`/jobs/${j.id}`}>{j.name}</Link>
                  <span className="muted">{j.queueName}</span>
                  <span className="num muted">{ago(j.createdAt, now)}</span>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>
    </>
  );
}

function Total({ label, value, note, to }: { label: string; value: string; note?: string; to: string }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd><Link to={to}>{value}</Link>{note && <small>{note}</small>}</dd>
    </div>
  );
}

const STUCK: Record<StuckJob["reason"], string> = {
  worker_lost: "its worker is gone",
  running_long: "has been running for a long time",
  waiting_long: "is due, but no worker has picked it up",
};

/** One list, most urgent first. Every row says what is wrong and leads to the place to fix it. */
function Attention({ data, now }: { data: Jsonify<OverviewData>; now: number }) {
  const { lostWorkers, stuckJobs, failingQueues, deadLetters, pausedQueues } = data.attention;
  const rows: { key: string; tone: "bad" | "warn"; label: string; text: ReactNode; detail?: string | null; to: string; action: string }[] = [
    ...(data.workers.online === 0
      ? [{ key: "no-worker", tone: "warn" as const, label: "No worker", to: "/workers", action: "Workers", text: "No worker is online, so jobs wait until one starts" }]
      : []),
    ...lostWorkers.map((w) => ({
      key: w.id, tone: "bad" as const, label: "Worker lost", to: "/workers", action: "Workers",
      text: <><b>{w.hostname}</b> stopped reporting {ago(w.lastHeartbeat, now)}{w.heldJobs > 0 && <> while holding {plural(w.heldJobs, "job")}</>}</>,
    })),
    ...stuckJobs.map((j) => ({
      key: j.id, tone: "warn" as const, label: "Stuck job", to: `/jobs/${j.id}`, action: "Job",
      text: <><b>{j.name}</b> in {j.queueName} {STUCK[j.reason]}, since {ago(j.since, now)}</>,
    })),
    ...failingQueues.map((q) => ({
      key: q.id, tone: "bad" as const, label: "Failing queue", to: `/dlq?queueId=${q.id}`, action: "Failures",
      text: <><b>{q.name}</b>: {count(q.failed)} of {plural(q.finished, "job")} failed</>, detail: q.lastError,
    })),
    ...pausedQueues.map((q) => ({
      key: q.id, tone: "warn" as const, label: "Queue paused", to: "/queues", action: "Queues",
      text: <><b>{q.name}</b> is paused with {plural(q.waiting, "job")} waiting</>,
    })),
  ];
  return (
    <>
      {deadLetters.unreviewed > 0 && (
        <p className="attention-lead">
          <Link to="/dlq">{plural(deadLetters.unreviewed, "dead letter")} to review</Link>
          {deadLetters.inWindow > 0 && <span className="muted">, {count(deadLetters.inWindow)} new in {data.windowHours} h</span>}
        </p>
      )}
      {rows.length === 0 && deadLetters.unreviewed === 0 && (
        <p className="state"><Status tone="ok" shape="check">Nothing needs attention. Queues, workers and jobs are fine.</Status></p>
      )}
      <ul className="rows attention">
        {rows.map((r) => (
          <li key={r.key}>
            <Status tone={r.tone} shape={r.tone === "bad" ? "cross" : "alert"}>{r.label}</Status>
            <div>
              <p>{r.text}</p>
              {r.detail && <p className="error-text">{r.detail}</p>}
            </div>
            <Link to={r.to} aria-label={`${r.action}: ${r.label}`}>{r.action}</Link>
          </li>
        ))}
        {deadLetters.groups.map((d) => (
          <li key={d.newestId}>
            <Status tone="bad" shape="cross">{d.count === 1 ? "Dead letter" : `${count(d.count)} dead letters`}</Status>
            <div>
              <p><b>{d.jobName}</b> in {d.queueName}, {d.count > 1 && "last "}{ago(d.lastAt, now)}</p>
              <p className="error-text">{d.finalError}</p>
            </div>
            <Link to={`/dlq/${d.newestId}`} aria-label={`Diagnose ${d.jobName}`}>Diagnose</Link>
          </li>
        ))}
      </ul>
    </>
  );
}
