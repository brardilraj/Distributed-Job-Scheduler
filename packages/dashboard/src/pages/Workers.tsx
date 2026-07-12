import { useEffect, useState } from "react";
import StatusBadge from "../components/StatusBadge";
import { workers as workersApi } from "../api/client";

const IcoServer = () => (
  <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    <rect x="1" y="2" width="16" height="5" rx="1.5" />
    <rect x="1" y="11" width="16" height="5" rx="1.5" />
    <circle cx="4.5" cy="4.5" r="0.8" fill="currentColor" stroke="none" />
    <circle cx="4.5" cy="13.5" r="0.8" fill="currentColor" stroke="none" />
    <path d="M8 4.5h6M8 13.5h6" />
  </svg>
);

const IcoCpu = () => (
  <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    <rect x="4" y="4" width="10" height="10" rx="2" />
    <path d="M7 1v3M11 1v3M7 14v3M11 14v3M1 7h3M1 11h3M14 7h3M14 11h3" />
    <rect x="7" y="7" width="4" height="4" rx="1" />
  </svg>
);

function timeAgo(d: string | null) {
  if (!d) return "—";
  const diff = (Date.now() - new Date(d).getTime()) / 1000;
  if (diff < 60)   return `${Math.round(diff)}s ago`;
  if (diff < 3600) return `${Math.round(diff / 60)}m ago`;
  return `${Math.round(diff / 3600)}h ago`;
}

function isStale(last: string | null) {
  if (!last) return true;
  return (Date.now() - new Date(last).getTime()) > 30000;
}

export default function Workers() {
  const projectId = localStorage.getItem("projectId") ?? "";
  const [workerList, setWorkerList] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<"all" | "active" | "offline">("all");

  const load = async () => {
    if (!projectId) { setLoading(false); return; }
    setLoading(true);
    try {
      const data = await workersApi.list(projectId);
      setWorkerList(data ?? []);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    const interval = setInterval(load, 5000);
    return () => clearInterval(interval);
  }, [projectId]);

  const filtered = workerList.filter((w) => {
    if (filter === "active")  return w.status !== "offline";
    if (filter === "offline") return w.status === "offline";
    return true;
  });

  const activeCount  = workerList.filter((w) => w.status !== "offline").length;
  const busyCount    = workerList.filter((w) => w.status === "busy").length;
  const offlineCount = workerList.filter((w) => w.status === "offline").length;
  const totalJobs    = workerList.reduce((sum, w) => sum + Number(w.currentJobs ?? 0), 0);

  if (loading) return (
    <div className="loading-center">
      <div className="spinner spinner-lg" aria-label="Loading workers" />
      <span style={{ fontSize: "var(--text-sm)", color: "var(--text-muted)" }}>Fetching workers…</span>
    </div>
  );

  return (
    <div>
      {/* Header */}
      <div className="page-header">
        <div style={{ flex: 1 }}>
          <h1>Workers</h1>
          <p>Real-time worker health and job utilization</p>
        </div>
        <button className="btn btn-ghost btn-sm" onClick={load} aria-label="Refresh workers">
          <svg width="14" height="14" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M1 4v6h6M17 14V8h-6" /><path d="M16.5 4A8 8 0 003 7M1.5 14a8 8 0 0013.5 3" />
          </svg>
          Refresh
        </button>
      </div>

      <div className="page-body">
        {/* Summary metrics */}
        <div className="metrics-grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(160px, 1fr))" }}>
          <div className="metric-card brand">
            <div className="metric-header">
              <span className="metric-label">Total</span>
              <div className="metric-icon-wrap" aria-hidden="true">
                <div className="metric-icon-bg" />
                <div className="metric-icon-content"><IcoServer /></div>
              </div>
            </div>
            <div className="metric-value">{workerList.length}</div>
            <div className="metric-subtitle">Registered workers</div>
          </div>
          <div className="metric-card success">
            <div className="metric-header">
              <span className="metric-label">Active</span>
              <div className="metric-icon-wrap" aria-hidden="true">
                <div className="metric-icon-bg" style={{ background: "var(--success)" }} />
                <div className="metric-icon-content" style={{ color: "var(--success)" }}><IcoServer /></div>
              </div>
            </div>
            <div className="metric-value">{activeCount}</div>
            <div className="metric-subtitle">Online workers</div>
          </div>
          <div className="metric-card info">
            <div className="metric-header">
              <span className="metric-label">Busy</span>
              <div className="metric-icon-wrap" aria-hidden="true">
                <div className="metric-icon-bg" style={{ background: "#0891B2" }} />
                <div className="metric-icon-content" style={{ color: "#0891B2" }}><IcoCpu /></div>
              </div>
            </div>
            <div className="metric-value">{busyCount}</div>
            <div className="metric-subtitle">Processing jobs</div>
          </div>
          <div className="metric-card brand">
            <div className="metric-header">
              <span className="metric-label">Running Jobs</span>
              <div className="metric-icon-wrap" aria-hidden="true">
                <div className="metric-icon-bg" />
                <div className="metric-icon-content"><IcoCpu /></div>
              </div>
            </div>
            <div className="metric-value">{totalJobs}</div>
            <div className="metric-subtitle">Across all workers</div>
          </div>
        </div>

        {/* Filter + worker list */}
        <div className="table-container">
          <div className="table-header">
            <span className="table-title">All Workers</span>
            <div style={{ display: "flex", gap: "var(--space-3)", alignItems: "center" }}>
              <div className="filter-bar">
                {(["all", "active", "offline"] as const).map((f) => (
                  <button key={f} className={`filter-chip ${filter === f ? "active" : ""}`} onClick={() => setFilter(f)}>
                    {f === "all" ? `All (${workerList.length})` : f === "active" ? `Active (${activeCount})` : `Offline (${offlineCount})`}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {filtered.length === 0 ? (
            <div className="empty-state">
              <div className="empty-state-icon"><IcoServer /></div>
              <div className="empty-title">No workers found</div>
              <div className="empty-desc">
                Start a worker process to begin processing jobs. Workers auto-register on startup.
              </div>
              <div style={{ marginTop: "var(--space-4)", background: "#0F172A", borderRadius: "var(--radius-lg)", padding: "var(--space-4) var(--space-5)", textAlign: "left", display: "inline-block" }}>
                <code style={{ fontFamily: "var(--font-mono)", fontSize: 13, color: "#86EFAC" }}>npm run worker</code>
              </div>
            </div>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Hostname</th>
                  <th>Status</th>
                  <th>Jobs / Capacity</th>
                  <th>Utilization</th>
                  <th>PID</th>
                  <th>Last Heartbeat</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((w: any) => {
                  const active = Number(w.currentJobs ?? 0);
                  const cap    = Number(w.concurrency ?? 5);
                  const pct    = cap > 0 ? Math.round((active / cap) * 100) : 0;
                  const stale  = isStale(w.lastHeartbeat);

                  return (
                    <tr key={w.id} style={{ cursor: "default" }}>
                      <td className="td-primary">
                        <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}>
                          <span style={{ fontFamily: "var(--font-mono)", fontSize: 13 }}>{w.hostname}</span>
                          {stale && w.status !== "offline" && (
                            <span style={{ fontSize: 10, fontWeight: 700, color: "var(--warning)", background: "rgba(217,119,6,0.1)", padding: "1px 6px", borderRadius: "var(--radius-full)", border: "1px solid rgba(217,119,6,0.2)" }}>
                              Stale
                            </span>
                          )}
                        </div>
                      </td>
                      <td><StatusBadge status={w.status} size="sm" /></td>
                      <td style={{ fontWeight: 600 }}>
                        <span style={{ color: "var(--accent)" }}>{active}</span>
                        <span style={{ color: "var(--text-muted)" }}> / {cap}</span>
                      </td>
                      <td style={{ minWidth: 120 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}>
                          <div className="progress-bar" style={{ flex: 1 }}>
                            <div className="progress-fill" style={{
                              width: `${pct}%`,
                              background: pct >= 90 ? "var(--warning)" : pct >= 60 ? "var(--accent)" : "var(--success)",
                            }} />
                          </div>
                          <span style={{ fontSize: 12, fontWeight: 600, color: "var(--text-muted)", minWidth: 30 }}>{pct}%</span>
                        </div>
                      </td>
                      <td className="mono">{w.pid}</td>
                      <td className="mono">{timeAgo(w.lastHeartbeat)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
