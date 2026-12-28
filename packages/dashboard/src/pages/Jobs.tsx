import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { JOB_STATUSES, type JobListItem, type Jsonify, type Paginated, type QueueSummary } from "@job-scheduler/shared";
import { NewJobDialog } from "../components/NewJobDialog";
import { PageHead } from "../components/Section";
import { Empty, ErrorNotice, Loading } from "../components/States";
import { Attempts, jobStatusName, JobStatusLabel } from "../components/Status";
import { Pager, Table, type Column } from "../components/Table";
import { ago, count, duration, shortId } from "../lib/format";
import { useApi, useNow } from "../lib/hooks";
import { useProject } from "../lib/session";

const STATUS_FILTERS: [value: string, label: string][] = [
  ["", "Any status"],
  ["queued,scheduled", "Waiting"],
  ["claimed,running", "Active"],
  ["failed,dead", "Failed or dead"],
  ...JOB_STATUSES.map((s): [string, string] => [s, jobStatusName(s)]),
];

export default function Jobs() {
  const { id, canEdit } = useProject();
  const navigate = useNavigate();
  const now = useNow();
  const [creating, setCreating] = useState(false);
  const [params, setParams] = useSearchParams();
  const filters = { name: params.get("name") ?? "", status: params.get("status") ?? "", queueId: params.get("queueId") ?? "", page: params.get("page") ?? "1" };
  const filtered = Boolean(filters.name || filters.status || filters.queueId);
  const set = (values: Partial<typeof filters>) =>
    setParams(Object.fromEntries(Object.entries({ ...filters, page: "1", ...values }).filter(([, v]) => v)), { replace: true });

  // The box answers at once. The search waits until typing stops.
  const [search, setSearch] = useState(filters.name);
  useEffect(() => {
    if (search === filters.name) return;
    const timer = setTimeout(() => set({ name: search }), 250);
    return () => clearTimeout(timer);
  });

  const queues = useApi<QueueSummary[]>(`/api/projects/${id}/queues`);
  const query = new URLSearchParams(Object.entries({ ...filters, limit: "30" }).filter(([, v]) => v));
  const list = useApi<Paginated<JobListItem>>(`/api/projects/${id}/jobs?${query}`, (e) => e.type.startsWith("job.") || e.type === "batch.created");

  const columns: Column<Jsonify<JobListItem>>[] = [
    { label: "Job", render: (j) => j.name },
    { label: "Status", render: (j) => <JobStatusLabel status={j.status} attempts={j.attemptCount} /> },
    { label: "Queue", render: (j) => j.queueName },
    { label: "Attempts", render: (j) => <Attempts status={j.status} used={j.attemptCount} max={j.maxAttempts} /> },
    { label: "Duration", align: "end", render: (j) => duration(j.elapsedMs) },
    { label: "Created", align: "end", render: (j) => ago(j.createdAt, now) },
    { label: "ID", wideOnly: true, align: "end", render: (j) => <span className="mono">{shortId(j.id)}</span> },
  ];
  return (
    <>
      <PageHead title="Jobs" documentTitle="Jobs">
        {canEdit && <button className="button is-primary" onClick={() => setCreating(true)}>New job</button>}
      </PageHead>
      <div className="filters">
        <label className="grow">
          <span className="visually-hidden">Search by name</span>
          <input type="search" placeholder="Search by name" value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
        <label>
          <span className="visually-hidden">Status</span>
          <select value={filters.status} onChange={(e) => set({ status: e.target.value })}>
            {STATUS_FILTERS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label>
          <span className="visually-hidden">Queue</span>
          <select value={filters.queueId} onChange={(e) => set({ queueId: e.target.value })}>
            <option value="">All queues</option>
            {queues.data?.map((q) => <option key={q.id} value={q.id}>{q.name}</option>)}
          </select>
        </label>
        {list.data && <span className="muted num">{count(list.data.pagination.total)} found</span>}
      </div>
      <ErrorNotice error={list.error} onRetry={list.reload} />
      {!list.data ? !list.error && <Loading what="jobs" />
        : list.data.data.length === 0 ? (
          <Empty title={filtered ? "No jobs match" : "No jobs yet"}>
            {filtered && (
              <button className="text-button" onClick={() => { setSearch(""); setParams({}, { replace: true }); }}>Clear the filters</button>
            )}
          </Empty>
        ) : (
          <>
            <Table caption="Jobs" rows={list.data.data} rowKey={(j) => j.id} columns={columns} href={(j) => `/jobs/${j.id}`} stale={list.stale} />
            <Pager {...list.data.pagination} onPage={(p) => set({ page: String(p) })} />
          </>
        )}
      {creating && queues.data && (
        <NewJobDialog queues={queues.data} onClose={() => setCreating(false)} onCreated={(jobId) => navigate(`/jobs/${jobId}`)} />
      )}
    </>
  );
}
