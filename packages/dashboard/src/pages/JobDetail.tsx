import { useEffect, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import StatusBadge from "../components/StatusBadge";
import { jobs as jobsApi } from "../api/client";

function formatDuration(ms: number | null) {
  if (!ms) return "—";
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

function formatDate(d: string | null) {
  if (!d) return "—";
  return new Date(d).toLocaleString();
}

export default function JobDetail() {
  const { jobId } = useParams<{ jobId: string }>();
  const navigate = useNavigate();
  const [job, setJob] = useState<any>(null);
  const [logs, setLogs] = useState<any[]>([]);
  const [executions, setExecutions] = useState<any[]>([]);
  const [tab, setTab] = useState<"details" | "logs" | "executions">("details");
  const [loading, setLoading] = useState(true);

  const load = async () => {
    if (!jobId) return;
    try {
      const [j, l, e] = await Promise.all([
        jobsApi.get(jobId),
        jobsApi.logs(jobId),
        jobsApi.executions(jobId),
      ]);
      setJob(j);
      setLogs(l);
      setExecutions(e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, [jobId]);

  const handleRetry = async () => {
    await jobsApi.retry(jobId!);
    load();
  };

  const handleCancel = async () => {
    if (!confirm("Cancel this job?")) return;
    await jobsApi.cancel(jobId!);
    navigate(-1);
  };

  if (loading) return <div className="loading-center"><div className="spinner spinner-lg" /></div>;
  if (!job) return <div className="loading-center" style={{ color: "var(--danger)" }}>Job not found</div>;

  return (
    <div>
      <div className="page-header">
        <button className="btn btn-secondary btn-sm" onClick={() => navigate(-1)}>← Back</button>
        <div style={{ flex: 1, marginLeft: "var(--space-3)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)" }}>
            <h1 style={{ fontSize: "var(--text-xl)", fontWeight: 700 }}>{job.name}</h1>
            <StatusBadge status={job.status} />
          </div>
          <p className="mono" style={{ fontSize: "var(--text-xs)", color: "var(--text-muted)", marginTop: 2 }}>{job.id}</p>
        </div>
        <div style={{ display: "flex", gap: "var(--space-2)" }}>
          {["failed", "dead", "cancelled"].includes(job.status) && (
            <button className="btn btn-success btn-sm" onClick={handleRetry}>↩ Retry</button>
          )}
          {["queued", "scheduled"].includes(job.status) && (
            <button className="btn btn-danger btn-sm" onClick={handleCancel}>✕ Cancel</button>
          )}
        </div>
      </div>

      <div className="page-body">
        {/* Metric strip */}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "var(--space-3)", marginBottom: "var(--space-5)" }}>
          {[
            { label: "Attempts", val: `${job.attemptCount} / ${job.maxAttempts}` },
            { label: "Priority", val: `P${job.priority}` },
            { label: "Duration", val: formatDuration(job.elapsedMs) },
            { label: "Queue", val: job.queue?.name ?? "—" },
          ].map((m) => (
            <div key={m.label} style={{ background: "var(--bg-surface)", border: "1px solid var(--border-subtle)", borderRadius: "var(--radius-md)", padding: "var(--space-4)" }}>
              <div style={{ fontSize: "var(--text-xs)", color: "var(--text-muted)" }}>{m.label}</div>
              <div style={{ fontSize: "var(--text-lg)", fontWeight: 700, marginTop: "var(--space-1)" }}>{m.val}</div>
            </div>
          ))}
        </div>

        {/* Tabs */}
        <div style={{ display: "flex", gap: "var(--space-1)", borderBottom: "1px solid var(--border-subtle)", marginBottom: "var(--space-5)" }}>
          {(["details", "logs", "executions"] as const).map((t) => (
            <button key={t} onClick={() => setTab(t)} style={{
              padding: "var(--space-2) var(--space-4)",
              background: "none", border: "none", cursor: "pointer",
              fontSize: "var(--text-sm)", fontWeight: 600,
              color: tab === t ? "var(--accent)" : "var(--text-muted)",
              borderBottom: tab === t ? "2px solid var(--accent)" : "2px solid transparent",
              marginBottom: -1,
              transition: "all var(--duration-base) var(--ease-default)",
            }} id={`tab-${t}`}>
              {t.charAt(0).toUpperCase() + t.slice(1)}
              {t === "logs" && logs.length > 0 && ` (${logs.length})`}
              {t === "executions" && executions.length > 0 && ` (${executions.length})`}
            </button>
          ))}
        </div>

        {/* Details Tab */}
        {tab === "details" && (
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "var(--space-4)" }}>
            <div className="card">
              <div className="card-title" style={{ marginBottom: "var(--space-4)" }}>Timeline</div>
              <div className="timeline">
                {[
                  { label: "Created", time: job.createdAt, status: "completed" },
                  { label: "Scheduled / Run At", time: job.runAt, status: "scheduled" },
                  ...(job.claimedAt ? [{ label: "Claimed by Worker", time: job.claimedAt, status: "running" }] : []),
                  ...(job.startedAt ? [{ label: "Started", time: job.startedAt, status: "running" }] : []),
                  ...(job.completedAt ? [{ label: "Completed", time: job.completedAt, status: "completed" }] : []),
                  ...(job.failedAt ? [{ label: "Failed", time: job.failedAt, status: "failed" }] : []),
                ].map((event, i) => (
                  <div className="timeline-item" key={i}>
                    <div className={`timeline-dot ${event.status}`} />
                    <div className="timeline-label">{event.label}</div>
                    <div className="timeline-time">{formatDate(event.time)}</div>
                  </div>
                ))}
              </div>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
              <div className="card">
                <div className="card-title" style={{ marginBottom: "var(--space-3)" }}>Payload</div>
                <pre className="code-block">{JSON.stringify(job.payload, null, 2)}</pre>
              </div>

              {job.result && (
                <div className="card">
                  <div className="card-title" style={{ marginBottom: "var(--space-3)" }}>Result</div>
                  <pre className="code-block">{JSON.stringify(job.result, null, 2)}</pre>
                </div>
              )}

              {(job.errorMessage || job.errorStack) && (
                <div className="card" style={{ borderColor: "hsl(0, 40%, 22%)" }}>
                  <div className="card-title" style={{ marginBottom: "var(--space-3)", color: "var(--danger)" }}>Error</div>
                  <div style={{ fontSize: "var(--text-sm)", color: "var(--danger)", marginBottom: "var(--space-3)" }}>
                    {job.errorMessage}
                  </div>
                  {job.errorStack && (
                    <pre className="code-block" style={{ maxHeight: 200 }}>{job.errorStack}</pre>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Logs Tab */}
        {tab === "logs" && (
          <div className="table-container">
            {logs.length === 0 ? (
              <div className="empty-state">
                <div className="empty-icon">📋</div>
                <div className="empty-title">No logs</div>
              </div>
            ) : (
              <div>
                {logs.map((log: any, i: number) => (
                  <div key={i} className="log-entry">
                    <span className="log-time">{formatDate(log.createdAt)}</span>
                    <span className={`log-level ${log.level}`}>{log.level}</span>
                    <span className="log-message">{log.message}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Executions Tab */}
        {tab === "executions" && (
          <div className="table-container">
            <table>
              <thead>
                <tr>
                  <th>Attempt</th>
                  <th>Status</th>
                  <th>Worker</th>
                  <th>Duration</th>
                  <th>Started</th>
                  <th>Error</th>
                </tr>
              </thead>
              <tbody>
                {executions.map((ex: any) => (
                  <tr key={ex.id}>
                    <td className="primary">#{ex.attemptNumber}</td>
                    <td><StatusBadge status={ex.status} /></td>
                    <td className="mono">{ex.workerId?.slice(0, 12) ?? "—"}</td>
                    <td className="mono">{formatDuration(ex.durationMs)}</td>
                    <td className="mono" style={{ fontSize: "11px" }}>{formatDate(ex.startedAt)}</td>
                    <td style={{ color: "var(--danger)", fontSize: "var(--text-xs)", maxWidth: 300 }}>
                      {ex.errorMessage ? ex.errorMessage.slice(0, 100) : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
