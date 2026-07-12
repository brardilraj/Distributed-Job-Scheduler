import { useEffect, useState } from "react";
import ThroughputChart from "../components/ThroughputChart";
import MetricCard from "../components/MetricCard";
import { metrics, queues as queuesApi } from "../api/client";

export default function Analytics() {
  const projectId = localStorage.getItem("projectId") ?? "";
  const [metricsData, setMetricsData] = useState<any>(null);
  const [window, setWindow] = useState(24);
  const [loading, setLoading] = useState(true);
  const [queueStats, setQueueStats] = useState<any[]>([]);

  const load = async () => {
    if (!projectId) { setLoading(false); return; }
    setLoading(true);
    try {
      const [m, q] = await Promise.all([
        metrics.project(projectId, window),
        queuesApi.list(projectId),
      ]);
      setMetricsData(m);
      setQueueStats(q.data ?? []);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, [projectId, window]);

  const jobs = metricsData?.jobs?.[0] ?? {};
  const throughput = metricsData?.throughput ?? [];

  const total = Number(jobs.total_jobs ?? 0);
  const completed = Number(jobs.completed ?? 0);
  const failed = Number(jobs.failed ?? 0) + Number(jobs.dead ?? 0);
  const successRate = total > 0 ? ((completed / total) * 100).toFixed(1) : "—";

  if (loading) return <div className="loading-center"><div className="spinner spinner-lg" /></div>;

  return (
    <div>
      <div className="page-header">
        <div style={{ flex: 1 }}>
          <h1>Analytics</h1>
          <p>Performance insights and job throughput</p>
        </div>
        <div style={{ display: "flex", gap: "var(--space-2)" }}>
          {[6, 24, 168].map((h) => (
            <button key={h} className={`filter-chip ${window === h ? "active" : ""}`}
              onClick={() => setWindow(h)}>
              {h === 6 ? "6h" : h === 24 ? "24h" : "7d"}
            </button>
          ))}
        </div>
        <button className="btn btn-secondary btn-sm" onClick={load}>↻</button>
      </div>

      <div className="page-body">
        <div className="metrics-grid" style={{ marginBottom: "var(--space-6)" }}>
          <MetricCard label="Success Rate" value={successRate === "—" ? "—" : `${successRate}%`}
            icon={
              <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><circle cx="9" cy="9" r="7"/><path d="M5.5 9.5l2.5 2.5L13 7"/></svg>
            } variant={Number(successRate) >= 95 ? "success" : Number(successRate) >= 80 ? "warning" : "danger"} />
          <MetricCard label="P50 Latency" value={jobs.p50_ms ? `${Math.round(Number(jobs.p50_ms))}ms` : "—"}
            icon={<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><circle cx="9" cy="9" r="7"/><path d="M9 5v4l2 2"/></svg>}
            variant="brand" />
          <MetricCard label="P95 Latency" value={jobs.p95_ms ? `${Math.round(Number(jobs.p95_ms))}ms` : "—"}
            icon={<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M1 9l4-4 4 4 4-4 4 4"/></svg>}
            variant="purple" />
          <MetricCard label="P99 Latency" value={jobs.p99_ms ? `${Math.round(Number(jobs.p99_ms))}ms` : "—"}
            icon={<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M2 13l4-4 3 3 4-5 3 3"/><path d="M2 16h14"/></svg>}
            variant="warning" />
        </div>

        {/* Throughput Chart */}
        <div style={{ marginBottom: "var(--space-6)" }}>
          <ThroughputChart data={throughput} title={`Job Throughput (${window}h)`} />
        </div>

        {/* Per-Queue Analytics */}
        {queueStats.length > 0 && (
          <div className="table-container">
            <div className="table-header">
              <span className="table-title">Per-Queue Performance</span>
            </div>
            <table>
              <thead>
                <tr>
                  <th>Queue</th>
                  <th>Total Jobs</th>
                  <th>Completed</th>
                  <th>Failed</th>
                  <th>Dead</th>
                  <th>Success Rate</th>
                  <th>Concurrency</th>
                </tr>
              </thead>
              <tbody>
                {queueStats.map((q: any) => {
                  const qTotal = Number(q.stats?.total ?? 0);
                  const qCompleted = Number(q.stats?.completed ?? 0);
                  const qFailed = Number(q.stats?.failed ?? 0) + Number(q.stats?.dead ?? 0);
                  const qSuccess = qTotal > 0 ? ((qCompleted / qTotal) * 100).toFixed(1) : "—";
                  return (
                    <tr key={q.id}>
                      <td className="primary">{q.name}</td>
                      <td>{qTotal.toLocaleString()}</td>
                      <td style={{ color: "var(--success)" }}>{qCompleted.toLocaleString()}</td>
                      <td style={{ color: "var(--danger)" }}>{qFailed.toLocaleString()}</td>
                      <td style={{ color: "var(--danger)" }}>{Number(q.stats?.dead ?? 0).toLocaleString()}</td>
                      <td>
                        <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}>
                          <div style={{ width: 60, height: 6, background: "var(--bg-page)", borderRadius: "var(--radius-full)", overflow: "hidden" }}>
                            <div style={{
                              height: "100%",
                              width: qSuccess === "—" ? "0" : `${Math.min(Number(qSuccess), 100)}%`,
                              background: Number(qSuccess) >= 95 ? "var(--success)" : Number(qSuccess) >= 80 ? "var(--warning)" : "var(--danger)",
                              borderRadius: "var(--radius-full)",
                            }} />
                          </div>
                          <span style={{ fontWeight: 600, color: Number(qSuccess) >= 95 ? "var(--success)" : "var(--danger)" }}>
                            {qSuccess}{qSuccess !== "—" ? "%" : ""}
                          </span>
                        </div>
                      </td>
                      <td style={{ color: "var(--text-muted)" }}>{q.concurrencyLimit}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
