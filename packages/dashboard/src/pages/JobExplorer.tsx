import { useEffect, useState, useCallback } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import StatusBadge from "../components/StatusBadge";
import { jobs as jobsApi, queues as queuesApi } from "../api/client";

const STATUS_FILTERS = ["all", "queued", "scheduled", "running", "completed", "failed", "dead", "cancelled"];

function formatDuration(ms: number | null) {
  if (!ms) return "—";
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  return `${(ms / 60000).toFixed(1)}m`;
}

function formatDate(d: string | null) {
  if (!d) return "—";
  return new Date(d).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export default function JobExplorer() {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const projectId = localStorage.getItem("projectId") ?? "";

  const [queueList, setQueueList] = useState<any[]>([]);
  const [jobList, setJobList] = useState<any[]>([]);
  const [pagination, setPagination] = useState({ page: 1, limit: 20, total: 0, pages: 1 });
  const [loading, setLoading] = useState(false);
  const [statusFilter, setStatusFilter] = useState(searchParams.get("status") ?? "all");
  const [selectedQueueId, setSelectedQueueId] = useState(searchParams.get("queueId") ?? "");
  const [search, setSearch] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [jobMode, setJobMode] = useState<"http" | "raw">("http");
  const [createForm, setCreateForm] = useState({ name: "http-request", payload: "{}", priority: 5, maxAttempts: 3, delayMs: "" });
  const [httpForm, setHttpForm] = useState({ url: "https://jsonplaceholder.typicode.com/posts/1", method: "GET", headers: "{\n  \"Content-Type\": \"application/json\"\n}", body: "{}" });
  const [jobType, setJobType] = useState<"immediate" | "delayed">("immediate");

  useEffect(() => {
    if (!projectId) { setLoading(false); return; }
    queuesApi.list(projectId).then((res) => setQueueList(res.data ?? []));
  }, [projectId]);

  const loadJobs = useCallback(async (page = 1) => {
    if (!selectedQueueId) return;
    setLoading(true);
    try {
      const params: Record<string, string> = { page: String(page), limit: "20" };
      if (statusFilter !== "all") params.status = statusFilter;
      if (search) params.name = search;
      const res = await jobsApi.list(selectedQueueId, params);
      setJobList(res.data ?? []);
      setPagination(res.pagination ?? { page: 1, limit: 20, total: 0, pages: 1 });
    } finally {
      setLoading(false);
    }
  }, [selectedQueueId, statusFilter, search]);

  useEffect(() => { loadJobs(1); }, [selectedQueueId, statusFilter, search]);

  const handleRetry = async (e: React.MouseEvent, jobId: string) => {
    e.stopPropagation();
    await jobsApi.retry(jobId);
    loadJobs(pagination.page);
  };

  const handleCancel = async (e: React.MouseEvent, jobId: string) => {
    e.stopPropagation();
    if (!confirm("Cancel this job?")) return;
    await jobsApi.cancel(jobId);
    loadJobs(pagination.page);
  };

  const handleCreateJob = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      let payload;
      if (jobMode === "http") {
        let headersObj = {};
        let bodyObj = undefined;
        try { headersObj = JSON.parse(httpForm.headers); } catch { throw new Error("Invalid headers JSON"); }
        try { bodyObj = JSON.parse(httpForm.body); } catch { bodyObj = httpForm.body; }
        
        payload = {
          url: httpForm.url,
          method: httpForm.method,
          headers: headersObj,
          body: bodyObj
        };
      } else {
        payload = JSON.parse(createForm.payload);
      }

      const jobData = { ...createForm, payload };
      if (jobMode === "http") {
        jobData.name = "http-request";
      }

      if (jobType === "delayed" && createForm.delayMs) {
        await jobsApi.createDelayed(selectedQueueId, { ...jobData, delayMs: Number(createForm.delayMs) });
      } else {
        await jobsApi.create(selectedQueueId, jobData);
      }
      setShowCreate(false);
      loadJobs(1);
    } catch (err: any) {
      alert(err.message);
    }
  };

  return (
    <div>
      <div className="page-header">
        <div style={{ flex: 1 }}>
          <h1>Job Explorer</h1>
          <p>
            {pagination.total.toLocaleString()} jobs found
          </p>
        </div>
        {selectedQueueId && (
          <button className="btn btn-primary" onClick={() => setShowCreate(true)} id="create-job-btn">
            <svg width="14" height="14" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true"><path d="M9 1v16M1 9h16" /></svg>
            New Job
          </button>
        )}
        <button className="btn btn-ghost btn-sm" onClick={() => loadJobs(pagination.page)} aria-label="Refresh jobs">
          <svg width="14" height="14" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M1 4v6h6M17 14V8h-6" /><path d="M16.5 4A8 8 0 003 7M1.5 14a8 8 0 0013.5 3" />
          </svg>
          Refresh
        </button>
      </div>

      <div className="page-body">
        {/* Filters */}
        <div style={{ display: "flex", gap: "var(--space-3)", marginBottom: "var(--space-4)", flexWrap: "wrap", alignItems: "center" }}>
          <select className="form-select" style={{ width: "200px" }} value={selectedQueueId}
            onChange={(e) => { setSelectedQueueId(e.target.value); setSearchParams({ queueId: e.target.value }); }}
            id="queue-filter">
            <option value="">Select Queue...</option>
            {queueList.map((q: any) => <option key={q.id} value={q.id}>{q.name}</option>)}
          </select>

          <div className="search-input">
            <span className="search-icon" aria-hidden="true">
              <svg width="14" height="14" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="7.5" cy="7.5" r="5.5" /><path d="M13 13l3 3" />
              </svg>
            </span>
            <input className="form-input" placeholder="Search jobs..." value={search}
              onChange={(e) => setSearch(e.target.value)} id="job-search" aria-label="Search jobs" />
          </div>

          <div className="filter-bar">
            {STATUS_FILTERS.map((s) => (
              <button key={s} className={`filter-chip ${statusFilter === s ? "active" : ""}`}
                onClick={() => setStatusFilter(s)} id={`filter-${s}`}>
                {s.charAt(0).toUpperCase() + s.slice(1)}
              </button>
            ))}
          </div>
        </div>

        {!selectedQueueId ? (
          <div className="empty-state">
            <div className="empty-state-icon">
              <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <path d="M2 5h14M2 9h10M2 13h7" />
              </svg>
            </div>
            <div className="empty-title">Select a Queue</div>
            <div className="empty-desc">Choose a queue from the dropdown to browse its jobs</div>
          </div>
        ) : (
          <div className="table-container">
            {loading ? (
              <div className="loading-center"><div className="spinner" /></div>
            ) : jobList.length === 0 ? (
              <div className="empty-state">
                <div className="empty-state-icon">
                  <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                    <circle cx="9" cy="9" r="7" /><path d="M9 5v4l2.5 2" />
                  </svg>
                </div>
                <div className="empty-title">No jobs found</div>
                <div className="empty-desc">No jobs match your current filter criteria</div>
              </div>
            ) : (
              <>
                <table>
                  <thead>
                    <tr>
                      <th>Job Name</th>
                      <th>Status</th>
                      <th>Attempt</th>
                      <th>Priority</th>
                      <th>Duration</th>
                      <th>Run At</th>
                      <th>Created</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {jobList.map((job: any) => (
                      <tr key={job.id} onClick={() => navigate(`/jobs/${job.id}`)}>
                        <td>
                          <div className="primary truncate" style={{ maxWidth: 220 }}>{job.name}</div>
                          <div className="mono">{job.id.slice(0, 8)}…</div>
                        </td>
                        <td><StatusBadge status={job.status} /></td>
                        <td style={{ textAlign: "center" }}>
                          <span style={{ fontWeight: 600 }}>{job.attemptCount}</span>
                          <span style={{ color: "var(--text-muted)" }}>/{job.maxAttempts}</span>
                        </td>
                        <td>
                          <span style={{ fontWeight: 700, color: job.priority <= 3 ? "var(--danger)" : "var(--text-secondary)" }}>
                            P{job.priority}
                          </span>
                        </td>
                        <td className="mono">{formatDuration(job.elapsedMs)}</td>
                        <td className="mono" style={{ fontSize: "11px" }}>{formatDate(job.runAt)}</td>
                        <td className="mono" style={{ fontSize: "11px" }}>{formatDate(job.createdAt)}</td>
                        <td onClick={(e) => e.stopPropagation()}>
                          <div style={{ display: "flex", gap: "var(--space-1)" }}>
                            {["failed", "dead", "cancelled"].includes(job.status) && (
                              <button className="btn btn-sm btn-success" onClick={(e) => handleRetry(e, job.id)}
                                id={`retry-${job.id}`} title="Retry job" aria-label="Retry job">
                                <svg width="12" height="12" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                                  <path d="M1 4v6h6M3.5 12A7 7 0 1016 9" />
                                </svg>
                                Retry
                              </button>
                            )}
                            {["queued", "scheduled"].includes(job.status) && (
                              <button className="btn btn-sm btn-danger" onClick={(e) => handleCancel(e, job.id)}
                                id={`cancel-${job.id}`} title="Cancel job" aria-label="Cancel job">
                                <svg width="12" height="12" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                                  <path d="M1 1l16 16M17 1L1 17" />
                                </svg>
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>

                {/* Pagination */}
                <div className="pagination">
                  <span className="pagination-info">
                    Showing {((pagination.page - 1) * pagination.limit) + 1}–{Math.min(pagination.page * pagination.limit, pagination.total)} of {pagination.total.toLocaleString()}
                  </span>
                  <div className="pagination-controls">
                    <button className="page-btn" disabled={pagination.page === 1} onClick={() => loadJobs(pagination.page - 1)}>‹</button>
                    <span style={{ fontSize: "var(--text-sm)", color: "var(--text-secondary)" }}>
                      Page {pagination.page} of {pagination.pages}
                    </span>
                    <button className="page-btn" disabled={pagination.page >= pagination.pages} onClick={() => loadJobs(pagination.page + 1)}>›</button>
                  </div>
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {/* Create Job Modal */}
      {showCreate && (
        <div className="modal-overlay" onClick={() => setShowCreate(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: "600px" }}>
            <div className="modal-header">
              <h2 className="modal-title">Create Job</h2>
              <button className="btn btn-icon btn-secondary" onClick={() => setShowCreate(false)} aria-label="Close">
                <svg width="16" height="16" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M1 1l16 16M17 1L1 17"/></svg>
              </button>
            </div>

            {/* Job type & Mode tabs */}
            <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "var(--space-4)" }}>
              <div style={{ display: "flex", gap: "var(--space-2)" }}>
                {(["immediate", "delayed"] as const).map((t) => (
                  <button key={t} type="button" className={`filter-chip ${jobType === t ? "active" : ""}`}
                    onClick={() => setJobType(t)} id={`job-type-${t}`}>
                    {t.charAt(0).toUpperCase() + t.slice(1)}
                  </button>
                ))}
              </div>
              <div style={{ display: "flex", gap: "var(--space-2)" }}>
                <button type="button" className={`filter-chip ${jobMode === "http" ? "active" : ""}`}
                  onClick={() => setJobMode("http")}>HTTP Webhook</button>
                <button type="button" className={`filter-chip ${jobMode === "raw" ? "active" : ""}`}
                  onClick={() => setJobMode("raw")}>Raw JSON</button>
              </div>
            </div>

            <form onSubmit={handleCreateJob}>
              {jobMode === "raw" ? (
                <>
                  <div className="form-group">
                    <label className="form-label">Job Name *</label>
                    <input className="form-input" placeholder="e.g., send-email" value={createForm.name}
                      onChange={(e) => setCreateForm({ ...createForm, name: e.target.value })} required id="job-name" />
                  </div>
                  <div className="form-group">
                    <label className="form-label">Payload (JSON)</label>
                    <textarea className="form-textarea" rows={6} value={createForm.payload}
                      onChange={(e) => setCreateForm({ ...createForm, payload: e.target.value })} id="job-payload" />
                  </div>
                </>
              ) : (
                <>
                  <div className="grid-2" style={{ gridTemplateColumns: "100px 1fr" }}>
                    <div className="form-group">
                      <label className="form-label">Method</label>
                      <select className="form-select" value={httpForm.method} onChange={(e) => setHttpForm({ ...httpForm, method: e.target.value })}>
                        {["GET", "POST", "PUT", "PATCH", "DELETE"].map(m => <option key={m} value={m}>{m}</option>)}
                      </select>
                    </div>
                    <div className="form-group">
                      <label className="form-label">URL *</label>
                      <input className="form-input" placeholder="https://api.example.com/webhook" value={httpForm.url}
                        onChange={(e) => setHttpForm({ ...httpForm, url: e.target.value })} required />
                    </div>
                  </div>
                  <div className="form-group">
                    <label className="form-label">Headers (JSON)</label>
                    <textarea className="form-textarea" style={{ fontFamily: "monospace", fontSize: "12px" }} rows={3} value={httpForm.headers}
                      onChange={(e) => setHttpForm({ ...httpForm, headers: e.target.value })} />
                  </div>
                  {["POST", "PUT", "PATCH"].includes(httpForm.method) && (
                    <div className="form-group">
                      <label className="form-label">Body (JSON or String)</label>
                      <textarea className="form-textarea" style={{ fontFamily: "monospace", fontSize: "12px" }} rows={4} value={httpForm.body}
                        onChange={(e) => setHttpForm({ ...httpForm, body: e.target.value })} />
                    </div>
                  )}
                </>
              )}
              
              <div className="grid-2">
                <div className="form-group">
                  <label className="form-label">Priority (1=highest)</label>
                  <input className="form-input" type="number" min={1} max={10} value={createForm.priority}
                    onChange={(e) => setCreateForm({ ...createForm, priority: Number(e.target.value) })} id="job-priority" />
                </div>
                <div className="form-group">
                  <label className="form-label">Max Attempts</label>
                  <input className="form-input" type="number" min={1} max={20} value={createForm.maxAttempts}
                    onChange={(e) => setCreateForm({ ...createForm, maxAttempts: Number(e.target.value) })} id="job-max-attempts" />
                </div>
              </div>
              {jobType === "delayed" && (
                <div className="form-group">
                  <label className="form-label">Delay (milliseconds)</label>
                  <input className="form-input" type="number" min={1} placeholder="e.g., 60000 for 1 minute"
                    value={createForm.delayMs} onChange={(e) => setCreateForm({ ...createForm, delayMs: e.target.value })}
                    required id="job-delay" />
                </div>
              )}
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setShowCreate(false)}>Cancel</button>
                <button type="submit" className="btn btn-primary" id="create-job-submit">Enqueue Job</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
