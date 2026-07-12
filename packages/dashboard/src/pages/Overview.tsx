import { useEffect, useState } from "react";
import MetricCard from "../components/MetricCard";
import StatusBadge from "../components/StatusBadge";
import { metrics, jobs as jobsApi, queues as queuesApi, workers as workersApi } from "../api/client";

// SVG Icons
const IcoJobs = () => (
  <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="9" cy="9" r="7" /><path d="M9 5v4l2.5 2" />
  </svg>
);
const IcoDone = () => (
  <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="9" cy="9" r="7" /><path d="M5.5 9.5l2.5 2.5L13 7" />
  </svg>
);
const IcoFailed = () => (
  <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="9" cy="9" r="7" /><path d="M6 6l6 6M12 6l-6 6" />
  </svg>
);
const IcoWorkers = () => (
  <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    <rect x="2" y="4" width="14" height="10" rx="2" /><path d="M6 4V3M12 4V3M2 8h14" />
  </svg>
);
const IcoQueues = () => (
  <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    <path d="M2 5h14M2 9h10M2 13h7" />
  </svg>
);
const IcoRunning = () => (
  <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    <path d="M5 9l3 3 5-5" /><circle cx="9" cy="9" r="7" />
  </svg>
);

function formatRelTime(d: string) {
  const diff = (Date.now() - new Date(d).getTime()) / 1000;
  if (diff < 60)  return `${Math.round(diff)}s ago`;
  if (diff < 3600) return `${Math.round(diff / 60)}m ago`;
  return `${Math.round(diff / 3600)}h ago`;
}

function formatMs(ms: number) {
  if (!ms) return "—";
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export default function Overview() {
  const projectId = localStorage.getItem("projectId") ?? "";
  const [metricsData, setMetricsData] = useState<any>(null);
  const [recentJobs, setRecentJobs] = useState<any[]>([]);
  const [queues, setQueues] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  const [workers, setWorkers] = useState<any[]>([]);

  const load = async () => {
    if (!projectId) { setLoading(false); return; }
    try {
      const [m, q, wResponse] = await Promise.all([
        metrics.project(projectId, 24),
        queuesApi.list(projectId),
        workersApi.list(projectId),
      ]);
      setMetricsData(m);
      setWorkers(wResponse ?? []);
      const qs = q.data ?? [];
      setQueues(qs);
      if (qs.length > 0) {
        const res = await jobsApi.list(qs[0].id, { limit: "8" });
        setRecentJobs(res.data ?? []);
      }
    } catch (e) { console.error(e); }
    finally { setLoading(false); }
  };

  useEffect(() => { load(); }, [projectId]);

  const jobs = metricsData?.jobs?.[0] ?? {};

  const total    = Number(jobs.total_jobs ?? 0);
  const completed = Number(jobs.completed ?? 0);
  const failed    = Number(jobs.failed ?? 0);
  const running   = Number(jobs.running ?? 0);
  const activeWorkers = workers.filter((w: any) => w.status !== "offline").length;

  if (loading) return (
    <div className="loading-center">
      <div className="spinner spinner-lg" aria-label="Loading" />
      <span style={{ fontSize: "var(--text-sm)", color: "var(--text-muted)" }}>Loading dashboard…</span>
    </div>
  );

  return (
    <div>
      {/* Header */}
      <div className="page-header">
        <div style={{ flex: 1 }}>
          <h1>Overview</h1>
          <p>System health and real-time job activity</p>
        </div>
        <button className="btn btn-ghost btn-sm" onClick={load} aria-label="Refresh data">
          <svg width="14" height="14" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M1 4v6h6M17 14V8h-6" /><path d="M16.5 4A8 8 0 003 7M1.5 14a8 8 0 0013.5 3" />
          </svg>
          Refresh
        </button>
      </div>

      <div className="page-body">
        {/* Metric Cards */}
        <div className="metrics-grid">
          <MetricCard label="Total Jobs" value={total} icon={<IcoJobs />} variant="brand" subtitle="All time" />
          <MetricCard label="Completed" value={completed} icon={<IcoDone />} variant="success"
            subtitle={total > 0 ? `${((completed / total) * 100).toFixed(1)}% success rate` : "—"} />
          <MetricCard label="Running Now" value={running} icon={<IcoRunning />} variant="info" subtitle="Active executions" />
          <MetricCard label="Failed" value={failed} icon={<IcoFailed />} variant="danger"
            subtitle={total > 0 ? `${((failed / total) * 100).toFixed(1)}% failure rate` : "—"} />
          <MetricCard label="Workers" value={activeWorkers} icon={<IcoWorkers />} variant="purple" subtitle={`of ${workers.length} total`} />
          <MetricCard label="Queues" value={queues.length} icon={<IcoQueues />} variant="brand" subtitle="Active queues" />
        </div>

        <div className="grid-2">
          {/* Recent Jobs */}
          <div className="table-container">
            <div className="table-header">
              <span className="table-title">Recent Jobs</span>
              <span style={{ fontSize: "var(--text-xs)", color: "var(--text-muted)" }}>
                {recentJobs.length} jobs
              </span>
            </div>
            {recentJobs.length === 0 ? (
              <div className="empty-state" style={{ padding: "var(--space-10)" }}>
                <div className="empty-state-icon"><IcoJobs /></div>
                <div className="empty-title">No jobs yet</div>
                <div className="empty-desc">Create a job from the Job Explorer to get started</div>
              </div>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>Job</th>
                    <th>Status</th>
                    <th>Duration</th>
                    <th>Created</th>
                  </tr>
                </thead>
                <tbody>
                  {recentJobs.map((j: any) => (
                    <tr key={j.id}>
                      <td className="td-primary truncate" style={{ maxWidth: 180 }}>{j.name}</td>
                      <td><StatusBadge status={j.status} size="sm" /></td>
                      <td className="mono">{formatMs(j.durationMs)}</td>
                      <td className="mono">{formatRelTime(j.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {/* Queue Health */}
          <div className="card">
            <div className="card-header">
              <div>
                <div className="card-title">Queue Health</div>
                <div className="card-subtitle">{queues.length} queues configured</div>
              </div>
            </div>
            {queues.length === 0 ? (
              <div className="empty-state" style={{ padding: "var(--space-8)" }}>
                <div className="empty-state-icon"><IcoQueues /></div>
                <div className="empty-title">No queues</div>
                <div className="empty-desc">Add a queue to start scheduling jobs</div>
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
                {queues.map((q: any) => {
                  const qTotal = Number(q.stats?.total ?? 0);
                  const qDone  = Number(q.stats?.completed ?? 0);
                  const pct    = qTotal > 0 ? Math.round((qDone / qTotal) * 100) : 0;
                  return (
                    <div key={q.id} style={{ padding: "var(--space-4)", background: "var(--bg-page)", borderRadius: "var(--radius-md)", border: "1px solid var(--border-subtle)" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "var(--space-2)" }}>
                        <div>
                          <span style={{ fontWeight: 700, fontSize: "var(--text-sm)", color: "var(--text-primary)" }}>{q.name}</span>
                          {q.paused && (
                            <span style={{ marginLeft: 8, fontSize: 11, fontWeight: 600, color: "var(--warning)", background: "rgba(217,119,6,0.09)", border: "1px solid rgba(217,119,6,0.15)", padding: "1px 7px", borderRadius: "var(--radius-full)" }}>
                              Paused
                            </span>
                          )}
                        </div>
                        <span style={{ fontSize: 12, fontWeight: 600, color: "var(--text-muted)" }}>{pct}%</span>
                      </div>
                      <div className="progress-bar">
                        <div
                          className="progress-fill"
                          style={{ width: `${pct}%`, background: q.paused ? "var(--warning)" : pct >= 90 ? "var(--success)" : "var(--accent)" }}
                          aria-valuenow={pct}
                          aria-valuemin={0}
                          aria-valuemax={100}
                          role="progressbar"
                        />
                      </div>
                      <div style={{ display: "flex", gap: "var(--space-4)", marginTop: "var(--space-2)", fontSize: 11, color: "var(--text-muted)", fontWeight: 500 }}>
                        <span>{Number(q.stats?.queued ?? 0)} queued</span>
                        <span>{Number(q.stats?.running ?? 0)} running</span>
                        <span>{Number(q.stats?.failed ?? 0)} failed</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Workers Status */}
        {workers.length > 0 && (
          <div className="card" style={{ marginTop: "var(--space-6)" }}>
            <div className="card-header">
              <div>
                <div className="card-title">Workers</div>
                <div className="card-subtitle">{activeWorkers} of {workers.length} active</div>
              </div>
            </div>
            <div className="workers-grid">
              {workers.map((w: any) => {
                const active = Number(w.currentJobs ?? 0);
                const concurrency = Number(w.concurrency ?? 5);
                const utilPct = concurrency > 0 ? Math.round((active / concurrency) * 100) : 0;
                return (
                  <div key={w.id} className={`worker-card ${w.status === "offline" ? "stale" : ""}`}>
                    <div className="worker-card-header">
                      <div>
                        <div className="worker-hostname">{w.hostname}</div>
                        <div className="worker-meta">PID {w.pid}</div>
                      </div>
                      <StatusBadge status={w.status} size="sm" />
                    </div>
                    <div>
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, color: "var(--text-muted)", fontWeight: 500, marginBottom: "var(--space-2)" }}>
                        <span>Utilization</span>
                        <span style={{ fontWeight: 700, color: "var(--text-primary)" }}>{active}/{concurrency} jobs</span>
                      </div>
                      <div className="progress-bar">
                        <div className="progress-fill" style={{ width: `${utilPct}%`, background: utilPct >= 90 ? "var(--warning)" : "var(--accent)" }} />
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
