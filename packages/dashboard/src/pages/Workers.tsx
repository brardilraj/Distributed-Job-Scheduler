import { useState } from "react";
import type { Jsonify, WorkerSummary } from "@job-scheduler/shared";
import { PageHead } from "../components/Section";
import { Empty, ErrorNotice, Loading } from "../components/States";
import { WorkerStateLabel } from "../components/Status";
import { Table, type Column } from "../components/Table";
import { ago } from "../lib/format";
import { useApi, useNow } from "../lib/hooks";
import { useProject } from "../lib/session";

type Worker = Jsonify<WorkerSummary>;

export default function Workers() {
  const { id } = useProject();
  const now = useNow();
  const [showAll, setShowAll] = useState(false);
  const { data, error, reload } = useApi<WorkerSummary[]>(`/api/projects/${id}/workers`, (e) => e.type === "worker.updated" || e.type.startsWith("job."));
  const online = data?.filter((w) => w.state === "online") ?? [];
  const offline = data?.filter((w) => w.state !== "online") ?? [];

  const columns: Column<Worker>[] = [
    { label: "Worker", render: (w) => w.hostname },
    { label: "State", render: (w) => <WorkerStateLabel state={w.state} /> },
    { label: "Busy", render: (w) => {
        const jobs = w.state === "online" ? (w.currentJobs ?? 0) : 0;
        return (
          <span className="load">
            <span className="meter" aria-hidden="true"><i style={{ width: `${(jobs / w.concurrency) * 100}%` }} /></span>
            <span className="num">{jobs}/{w.concurrency}</span>
          </span>
        );
      } },
    { label: "Queues", render: (w) => (w.queues?.length ? w.queues.join(", ") : "all") },
    { label: "Heartbeat", align: "end", render: (w) => ago(w.lastHeartbeat, now) },
    { label: "Started", align: "end", render: (w) => ago(w.registeredAt, now) },
    { label: "Process", wideOnly: true, align: "end", render: (w) => <span className="mono">{w.pid}</span> },
  ];
  return (
    <>
      <PageHead title="Workers" documentTitle="Workers" meta="A worker that stops sending heartbeats is marked as lost, and its jobs go back to the queue." />
      <ErrorNotice error={error} onRetry={reload} />
      {!data ? !error && <Loading what="workers" /> : (
        <>
          {online.length > 0 ? <Table caption="Online workers" rows={online} rowKey={(w) => w.id} columns={columns} /> : (
            <Empty title="No worker is online">
              <p>Jobs wait until one starts. Run <code>npm run worker</code> with this project's API key.</p>
            </Empty>
          )}
          {offline.length > 0 && (
            <details className="more" open={showAll} onToggle={(e) => setShowAll(e.currentTarget.open)}>
              <summary>{offline.length} stopped or lost in the last 7 days</summary>
              <Table caption="Stopped and lost workers" rows={offline} rowKey={(w) => w.id} columns={columns} />
            </details>
          )}
        </>
      )}
    </>
  );
}
