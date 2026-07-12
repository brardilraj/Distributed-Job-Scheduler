import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import StatusBadge from "../components/StatusBadge";
import { queues as queuesApi } from "../api/client";

export default function Queues() {
  const projectId = localStorage.getItem("projectId") ?? "";
  const [queueList, setQueueList] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState({ name: "", description: "", priority: 5, concurrencyLimit: 10, deadLetterQueueEnabled: true });
  const [submitting, setSubmitting] = useState(false);
  const navigate = useNavigate();

  const load = async () => {
    if (!projectId) { setLoading(false); return; }
    try {
      const res = await queuesApi.list(projectId);
      setQueueList(res.data ?? []);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, [projectId]);

  const handlePause = async (queueId: string, paused: boolean) => {
    if (paused) await queuesApi.resume(queueId);
    else await queuesApi.pause(queueId);
    load();
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      await queuesApi.create(projectId, form);
      setShowCreate(false);
      setForm({ name: "", description: "", priority: 5, concurrencyLimit: 10, deadLetterQueueEnabled: true });
      load();
    } finally {
      setSubmitting(false);
    }
  };

  const IcoQueues = () => (
    <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2 5h14M2 9h10M2 13h7" />
    </svg>
  );

  if (loading) return <div className="loading-center"><div className="spinner spinner-lg" aria-label="Loading queues" /></div>;

  return (
    <div>
      <div className="page-header">
        <div style={{ flex: 1 }}>
          <h1>Queues</h1>
          <p>{queueList.length} queue{queueList.length !== 1 ? "s" : ""} configured</p>
        </div>
        <button className="btn btn-primary" onClick={() => setShowCreate(true)} id="create-queue-btn">
          <svg width="14" height="14" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true"><path d="M9 1v16M1 9h16" /></svg>
          New Queue
        </button>
      </div>

      <div className="page-body">
        {queueList.length === 0 ? (
          <div className="empty-state">
            <div className="empty-state-icon"><IcoQueues /></div>
            <div className="empty-title">No queues yet</div>
            <div className="empty-desc">Create your first job queue to start scheduling background work.</div>
            <button className="btn btn-primary" style={{ marginTop: "var(--space-4)" }} onClick={() => setShowCreate(true)}>Create Queue</button>
          </div>
        ) : (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(340px, 1fr))", gap: "var(--space-4)" }}>
            {queueList.map((q: any) => (
              <div key={q.id} className="card" style={{ cursor: "pointer", transition: "all var(--duration-base) var(--ease-default)" }}
                onClick={() => navigate(`/jobs?queueId=${q.id}`)}>
                <div className="card-header">
                  <div>
                    <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}>
                      <span className="card-title">{q.name}</span>
                      <StatusBadge status={q.paused ? "cancelled" : "idle"} size="sm" />
                    </div>
                    {q.description && <div className="card-subtitle">{q.description}</div>}
                  </div>
                  <div style={{ display: "flex", gap: "var(--space-2)" }} onClick={(e) => e.stopPropagation()}>
                    <button
                      className={`btn btn-sm ${q.paused ? "btn-success" : "btn-secondary"}`}
                      onClick={() => handlePause(q.id, q.paused)}
                      id={`queue-toggle-${q.id}`}
                      aria-label={q.paused ? `Resume queue ${q.name}` : `Pause queue ${q.name}`}
                    >
                      {q.paused ? "Resume" : "Pause"}
                    </button>
                  </div>
                </div>

                {/* Stats Grid */}
                <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "var(--space-2)", marginBottom: "var(--space-4)" }}>
                  {[
                    { label: "Queued", val: q.stats?.queued ?? 0, color: "var(--status-queued)" },
                    { label: "Running", val: q.stats?.running ?? 0, color: "var(--accent)" },
                    { label: "Failed", val: q.stats?.failed ?? 0, color: "var(--danger)" },
                  ].map((s) => (
                    <div key={s.label} style={{ textAlign: "center", padding: "var(--space-3)", background: "var(--bg-page)", borderRadius: "var(--radius-md)", border: "1px solid var(--border-subtle)" }}>
                      <div style={{ fontSize: "var(--text-xl)", fontWeight: 800, color: s.color, letterSpacing: "-0.02em" }}>{Number(s.val).toLocaleString()}</div>
                      <div style={{ fontSize: 10, color: "var(--text-muted)", fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.06em", marginTop: "2px" }}>{s.label}</div>
                    </div>
                  ))}
                </div>

                {/* Config details */}
                <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-2)" }}>
                  {[
                    { label: `Priority ${q.priority}` },
                    { label: `Concurrency ${q.concurrencyLimit}` },
                    ...(q.deadLetterQueueEnabled ? [{ label: "DLQ enabled" }] : []),
                  ].map((chip) => (
                    <span key={chip.label} className="filter-chip active">{chip.label}</span>
                  ))}
                </div>

                <div style={{ fontSize: "var(--text-xs)", color: "var(--text-muted)", marginTop: "var(--space-3)" }}>
                  {Number(q.stats?.total ?? 0).toLocaleString()} total · {Number(q.stats?.completed ?? 0).toLocaleString()} completed
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Create Queue Modal */}
      {showCreate && (
        <div className="modal-overlay" onClick={() => setShowCreate(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2 className="modal-title">Create Queue</h2>
              <button className="btn btn-icon btn-secondary" onClick={() => setShowCreate(false)} aria-label="Close">
                <svg width="16" height="16" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M1 1l16 16M17 1L1 17"/></svg>
              </button>
            </div>
            <form onSubmit={handleCreate}>
              <div className="form-group">
                <label className="form-label">Queue Name *</label>
                <input className="form-input" placeholder="e.g., email-notifications" value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })} required pattern="[a-z0-9_-]+" id="queue-name" />
                 <div className="form-hint">Lowercase letters, numbers, hyphens only</div>
              </div>
              <div className="form-group">
                <label className="form-label">Description</label>
                <input className="form-input" placeholder="What jobs does this queue handle?" value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })} id="queue-desc" />
              </div>
              <div className="grid-2">
                <div className="form-group">
                  <label className="form-label">Priority (1=highest)</label>
                  <input className="form-input" type="number" min={1} max={10} value={form.priority}
                    onChange={(e) => setForm({ ...form, priority: Number(e.target.value) })} id="queue-priority" />
                </div>
                <div className="form-group">
                  <label className="form-label">Concurrency Limit</label>
                  <input className="form-input" type="number" min={1} max={1000} value={form.concurrencyLimit}
                    onChange={(e) => setForm({ ...form, concurrencyLimit: Number(e.target.value) })} id="queue-concurrency" />
                </div>
              </div>
              <div className="form-group" style={{ display: "flex", alignItems: "center", gap: "var(--space-3)" }}>
                <input type="checkbox" id="dlq-enabled" checked={form.deadLetterQueueEnabled}
                  onChange={(e) => setForm({ ...form, deadLetterQueueEnabled: e.target.checked })} />
                <label htmlFor="dlq-enabled" style={{ cursor: "pointer", fontSize: "var(--text-sm)", fontWeight: 500, color: "var(--text-secondary)" }}>
                  Enable Dead Letter Queue
                </label>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setShowCreate(false)}>Cancel</button>
                <button type="submit" className="btn btn-primary" disabled={submitting} id="create-queue-submit">
                  {submitting ? <div className="spinner" style={{ width: 16, height: 16 }} /> : null}
                  Create Queue
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
