import { useSearchParams } from "react-router-dom";
import type { DlqListItem, Jsonify, Paginated, QueueSummary } from "@job-scheduler/shared";
import { CATEGORY_NAMES } from "../components/Diagnosis";
import { PageHead } from "../components/Section";
import { Empty, ErrorNotice, Loading } from "../components/States";
import { Pager, Table, type Column } from "../components/Table";
import { ago, count } from "../lib/format";
import { useApi, useNow } from "../lib/hooks";
import { useProject } from "../lib/session";

const STATES = [["open", "To review"], ["reviewed", "Reviewed"], ["all", "All"]] as const;

export default function DeadLetters() {
  const { id } = useProject();
  const now = useNow();
  const [params, setParams] = useSearchParams();
  const state = params.get("state") ?? "open";
  const queueId = params.get("queueId") ?? "";
  const page = Number(params.get("page") ?? 1);
  const set = (values: Record<string, string>) =>
    setParams(Object.fromEntries(Object.entries({ state, queueId, page: "1", ...values }).filter(([, v]) => v)), { replace: true });

  const queues = useApi<QueueSummary[]>(`/api/projects/${id}/queues`);
  const query = new URLSearchParams({ state, page: String(page), limit: "25", ...(queueId ? { queueId } : {}) });
  const list = useApi<Paginated<DlqListItem>>(
    `/api/projects/${id}/dlq?${query}`,
    (e) => ["job.dead", "job.requeued", "job.recovered", "dlq.updated", "diagnosis.updated"].includes(e.type)
  );

  const columns: Column<Jsonify<DlqListItem>>[] = [
    { label: "Job", render: (d) => d.jobName },
    { label: "Queue", render: (d) => d.queueName },
    { label: "Final error", render: (d) => <span className="error-text">{d.finalError ?? "none recorded"}</span> },
    { label: "Diagnosis", render: (d) => (d.diagnosedCategory ? CATEGORY_NAMES[d.diagnosedCategory] : <span className="muted">not yet</span>) },
    { label: "Attempts", align: "end", render: (d) => d.attemptCount },
    { label: "Failed", align: "end", render: (d) => ago(d.movedAt, now) },
  ];
  return (
    <>
      <PageHead title="Dead letters" documentTitle="Dead letters" meta="Jobs that used all their attempts. Open one to find out why." />
      <div className="filters">
        <div className="segmented" role="group" aria-label="State">
          {STATES.map(([value, label]) => (
            <button key={value} aria-pressed={state === value} onClick={() => set({ state: value })}>{label}</button>
          ))}
        </div>
        <label>
          <span className="visually-hidden">Queue</span>
          <select value={queueId} onChange={(e) => set({ queueId: e.target.value })}>
            <option value="">All queues</option>
            {queues.data?.map((q) => <option key={q.id} value={q.id}>{q.name}</option>)}
          </select>
        </label>
        {list.data && <span className="muted num">{count(list.data.pagination.total)} found</span>}
      </div>
      <ErrorNotice error={list.error} onRetry={list.reload} />
      {!list.data ? !list.error && <Loading what="dead letters" />
        : list.data.data.length === 0 ? (
          <Empty title={state === "open" ? "Nothing to review" : "No dead letters here"}>
            <p>Jobs appear here when their last attempt fails.</p>
          </Empty>
        ) : (
          <>
            <Table caption="Dead letters" rows={list.data.data} rowKey={(d) => d.id} columns={columns} href={(d) => `/dlq/${d.id}`} stale={list.stale} />
            <Pager {...list.data.pagination} onPage={(p) => set({ page: String(p) })} />
          </>
        )}
    </>
  );
}
