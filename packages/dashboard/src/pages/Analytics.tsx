import { useState } from "react";
import { Link } from "react-router-dom";
import type { Jsonify, Metrics } from "@job-scheduler/shared";
import { Facts, PageHead, Section } from "../components/Section";
import { ErrorNotice, Loading } from "../components/States";
import { Table } from "../components/Table";
import { ThroughputChart } from "../components/ThroughputChart";
import { ago, count, duration, percent } from "../lib/format";
import { useApi, useNow } from "../lib/hooks";
import { useProject } from "../lib/session";

const WINDOWS = [[24, "24 hours"], [168, "7 days"], [720, "30 days"]] as const;

export default function Analytics() {
  const { id } = useProject();
  const now = useNow();
  const [hours, setHours] = useState<number>(24);
  const { data, error, stale, reload } = useApi<Metrics>(`/api/projects/${id}/metrics?window=${hours}`, (e) =>
    ["job.completed", "job.failed", "job.dead"].includes(e.type)
  );
  return (
    <>
      <PageHead title="Analytics" documentTitle="Analytics" />
      <div className="filters">
        <div className="segmented" role="group" aria-label="Time range">
          {WINDOWS.map(([value, label]) => (
            <button key={value} aria-pressed={hours === value} onClick={() => setHours(value)}>{label}</button>
          ))}
        </div>
      </div>
      <ErrorNotice error={error} onRetry={reload} />
      {!data ? !error && <Loading what="metrics" /> : <Report data={data} stale={stale} now={now} />}
    </>
  );
}

function Report({ data, stale, now }: { data: Jsonify<Metrics>; stale: boolean; now: number }) {
  const { window: w } = data;
  const finished = w.completed + w.failed;
  return (
    <div className={stale ? "is-stale" : undefined}>
      <Section title="Finished jobs"><ThroughputChart points={data.throughput} /></Section>
      <div className="split">
        <Section title="Outcome">
          <Facts items={[["Completed", count(w.completed)], ["Failed", count(w.failed)], ["Failure rate", percent(w.failed, finished)]]} />
        </Section>
        <Section title="Duration of completed jobs">
          <Facts items={[["Median", duration(w.p50Ms)], ["95th percentile", duration(w.p95Ms)], ["99th percentile", duration(w.p99Ms)], ["Mean", duration(w.avgMs)]]} />
        </Section>
      </div>
      <Section title="By queue">
        {data.queues.length === 0 ? <p className="state">No job finished in this time.</p> : (
          <Table
            caption="Finished jobs by queue"
            rows={data.queues}
            rowKey={(q) => q.id}
            columns={[
              { label: "Queue", render: (q) => <Link to={`/jobs?queueId=${q.id}`}>{q.name}</Link> },
              { label: "Completed", align: "end", render: (q) => count(q.completed) },
              { label: "Failed", align: "end", render: (q) => count(q.failed) },
              { label: "Failure rate", align: "end", render: (q) => percent(q.failed, q.completed + q.failed) },
              { label: "95th percentile", align: "end", render: (q) => duration(q.p95Ms) },
            ]}
          />
        )}
      </Section>
      <Section title="Most common errors">
        {data.topErrors.length === 0 ? <p className="state">No failed attempts in this time.</p> : (
          <Table
            caption="Most common errors"
            rows={data.topErrors}
            rowKey={(e) => e.signature}
            columns={[
              { label: "Error", render: (e) => <span className="error-text">{e.example}</span> },
              { label: "Attempts", align: "end", render: (e) => count(e.count) },
              { label: "Last seen", align: "end", render: (e) => ago(e.lastSeen, now) },
            ]}
          />
        )}
      </Section>
    </div>
  );
}
