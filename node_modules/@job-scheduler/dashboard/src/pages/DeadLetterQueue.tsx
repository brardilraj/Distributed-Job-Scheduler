import { useEffect, useState } from "react";
import StatusBadge from "../components/StatusBadge";
import { dlq as dlqApi } from "../api/client";

export default function DeadLetterQueue() {
  const projectId = localStorage.getItem("projectId") ?? "";
  const [items, setItems] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<any>(null);
  const [aiSummary, setAiSummary] = useState<string | null>(null);
  const [aiLoading, setAiLoading] = useState(false);

  const load = async (p = 1) => {
    if (!projectId) { setLoading(false); return; }
    setLoading(true);
    try {
      const res = await dlqApi.list(projectId, { page: String(p), limit: "20" });
      setItems(res.data ?? []);
      setTotal(res.pagination?.total ?? 0);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(page); }, [page, projectId]);

  const handleRetry = async (dlqId: string) => {
    await dlqApi.retry(dlqId);
    load(page);
  };

  const handleDiscard = async (dlqId: string) => {
    if (!confirm("Permanently discard this job?")) return;
    await dlqApi.discard(dlqId);
    load(page);
  };

  const handleAiSummary = async (dlqId: string) => {
    setAiLoading(true);
    setAiSummary(null);
    try {
      const res = await dlqApi.aiSummary(dlqId);
      setAiSummary(res.summary);
    } catch {
      setAiSummary("Failed to generate AI summary. Check your Gemini API key.");
    } finally {
      setAiLoading(false);
    }
  };

  if (loading && items.length === 0) return <div className="loading-center"><div className="spinner spinner-lg" /></div>;

  return (
    <div>
      <div className="page-header">
        <div style={{ flex: 1 }}>
          <h1>Dead Letter Queue</h1>
          <p>{total} jobs requiring attention</p>
        </div>
        <button className="btn btn-ghost btn-sm" onClick={() => load(page)} aria-label="Refresh">
          <svg width="14" height="14" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M1 4v6h6M17 14V8h-6" /><path d="M16.5 4A8 8 0 003 7M1.5 14a8 8 0 0013.5 3" />
          </svg>
          Refresh
        </button>
      </div>

      <div className="page-body">
        {items.length === 0 ? (
          <div className="empty-state">
            <div className="empty-state-icon" style={{ color: "var(--success)" }}>
              <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="9" cy="9" r="7" /><path d="M5.5 9.5l2.5 2.5L13 7" />
              </svg>
            </div>
            <div className="empty-title">Dead Letter Queue is Empty</div>
            <div className="empty-desc">All jobs are healthy. No failed jobs need attention.</div>
          </div>
        ) : (
          <div style={{ display: "grid", gridTemplateColumns: selected ? "1fr 480px" : "1fr", gap: "var(--space-4)" }}>
            {/* List */}
            <div className="table-container">
              <table>
                <thead>
                  <tr>
                    <th>Job Name</th>
                    <th>Queue</th>
                    <th>Attempts</th>
                    <th>Final Error</th>
                    <th>Failed At</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((item: any) => (
                    <tr key={item.id} onClick={() => { setSelected(item); setAiSummary(null); }}
                      style={{ background: selected?.id === item.id ? "var(--bg-page)" : undefined }}>
                      <td>
                        <div className="primary">{item.job?.name ?? "—"}</div>
                        <div className="mono">{item.jobId?.slice(0, 8) ?? ""}…</div>
                      </td>
                      <td style={{ color: "var(--text-secondary)" }}>{item.queue?.name ?? "—"}</td>
                      <td style={{ textAlign: "center", fontWeight: 700, color: "var(--danger)" }}>
                        {item.attemptCount}
                      </td>
                      <td style={{ maxWidth: 240 }}>
                        <div style={{ color: "var(--danger)", fontSize: "var(--text-xs)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {item.finalError}
                        </div>
                        <div style={{ color: "var(--text-muted)", fontSize: "var(--text-xs)" }}>{item.reason}</div>
                      </td>
                      <td className="mono" style={{ fontSize: "11px" }}>
                        {new Date(item.createdAt).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                      </td>
                      <td onClick={(e) => e.stopPropagation()}>
                        <div style={{ display: "flex", gap: "var(--space-1)" }}>
                          <button className="btn btn-sm btn-success" onClick={() => handleRetry(item.id)}
                            title="Retry" id={`retry-dlq-${item.id}`} aria-label="Retry job">
                            <svg width="12" height="12" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                              <path d="M1 4v6h6M3.5 12A7 7 0 1016 9" />
                            </svg>
                          </button>
                          <button className="btn btn-sm btn-danger" onClick={() => handleDiscard(item.id)}
                            title="Discard" id={`discard-dlq-${item.id}`} aria-label="Discard job">
                            <svg width="12" height="12" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                              <path d="M2 5h14M7 2h4M6 5v9a1 1 0 001 1h4a1 1 0 001-1V5" />
                            </svg>
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              {/* Pagination */}
              <div className="pagination">
                <span className="pagination-info">{total} total dead jobs</span>
                <div className="pagination-controls">
                  <button className="page-btn" disabled={page === 1} onClick={() => setPage(page - 1)}>‹</button>
                  <span style={{ fontSize: "var(--text-sm)", color: "var(--text-secondary)" }}>Page {page}</span>
                  <button className="page-btn" disabled={items.length < 20} onClick={() => setPage(page + 1)}>›</button>
                </div>
              </div>
            </div>

            {/* Detail Panel */}
            {selected && (
              <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
                <div className="card">
                  <div className="card-header">
                    <div>
                      <div className="card-title">{selected.job?.name ?? "Job Detail"}</div>
                      <div className="card-subtitle">Dead after {selected.attemptCount} attempts</div>
                    </div>
                    <button className="btn btn-icon btn-secondary btn-sm" onClick={() => setSelected(null)} aria-label="Close detail panel">
                      <svg width="14" height="14" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M1 1l16 16M17 1L1 17"/></svg>
                    </button>
                  </div>

                  <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
                    <div>
                      <div style={{ fontSize: "var(--text-xs)", color: "var(--text-muted)", marginBottom: "var(--space-1)" }}>Error</div>
                      <div style={{ color: "var(--danger)", fontSize: "var(--text-sm)", background: "rgba(220,38,38,0.06)", border: "1px solid rgba(220,38,38,0.15)", borderRadius: "var(--radius-md)", padding: "var(--space-3)" }}>
                        {selected.finalError}
                      </div>
                    </div>

                    {selected.finalStack && (
                      <div>
                        <div style={{ fontSize: "var(--text-xs)", color: "var(--text-muted)", marginBottom: "var(--space-1)" }}>Stack Trace</div>
                        <pre className="code-block" style={{ maxHeight: 160 }}>{selected.finalStack}</pre>
                      </div>
                    )}

                    {selected.job?.payload && (
                      <div>
                        <div style={{ fontSize: "var(--text-xs)", color: "var(--text-muted)", marginBottom: "var(--space-1)" }}>Payload</div>
                        <pre className="code-block">{JSON.stringify(selected.job.payload, null, 2)}</pre>
                      </div>
                    )}
                  </div>

                  <div style={{ display: "flex", gap: "var(--space-2)", marginTop: "var(--space-4)" }}>
                    <button className="btn btn-success btn-sm" onClick={() => handleRetry(selected.id)}>
                      <svg width="12" height="12" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M1 4v6h6M3.5 12A7 7 0 1016 9" /></svg>
                      Retry
                    </button>
                    <button className="btn btn-danger btn-sm" onClick={() => handleDiscard(selected.id)}>
                      <svg width="12" height="12" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M2 5h14M7 2h4M6 5v9a1 1 0 001 1h4a1 1 0 001-1V5" /></svg>
                      Discard
                    </button>
                  </div>
                </div>

                {/* AI Summary */}
                <div className="card">
                  <div className="card-header">
                    <div className="card-title">
                      <svg width="16" height="16" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" style={{ display: "inline", marginRight: 6, verticalAlign: "middle" }} aria-hidden="true">
                        <path d="M9 1a8 8 0 100 16A8 8 0 009 1z" /><path d="M6 9c0-1.7 1.3-3 3-3s3 1.3 3 3-1.3 3-3 3" /><circle cx="9" cy="14.5" r="0.8" fill="currentColor" stroke="none" />
                      </svg>
                      AI Analysis
                    </div>
                    <button className="btn btn-secondary btn-sm" onClick={() => handleAiSummary(selected.id)}
                      disabled={aiLoading} id="ai-summary-btn">
                      {aiLoading ? <div className="spinner" style={{ width: 14, height: 14 }} /> : null}
                      {aiLoading ? "Analyzing..." : "Generate Summary"}
                    </button>
                  </div>

                  {aiSummary ? (
                    <div className="ai-summary">
                      <div className="ai-badge">✦ Gemini AI Analysis</div>
                      <div className="ai-text">{aiSummary}</div>
                    </div>
                  ) : (
                    <div style={{ fontSize: "var(--text-sm)", color: "var(--text-muted)", textAlign: "center", padding: "var(--space-6)" }}>
                      Click "Generate Summary" to get an AI-powered root cause analysis of this failure
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
