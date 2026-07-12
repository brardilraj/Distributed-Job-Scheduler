import { useEffect, useState } from "react";
import { queues as queuesApi, scheduled as scheduledApi } from "../api/client";

const CRON_PRESETS = [
  { label: "Every minute", value: "* * * * *" },
  { label: "Every 5 minutes", value: "*/5 * * * *" },
  { label: "Every 15 minutes", value: "*/15 * * * *" },
  { label: "Every hour", value: "0 * * * *" },
  { label: "Daily at midnight", value: "0 0 * * *" },
  { label: "Weekly (Monday)", value: "0 9 * * 1" },
];

export default function Scheduled() {
  const projectId = localStorage.getItem("projectId") ?? "";
  const [queueList, setQueueList] = useState<any[]>([]);
  const [selectedQueueId, setSelectedQueueId] = useState("");
  const [schedules, setSchedules] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState({ name: "", cronExpression: "*/5 * * * *", payload: "{}", maxAttempts: 3 });

  useEffect(() => {
    if (!projectId) { setLoading(false); return; }
    queuesApi.list(projectId).then((res) => {
      const qs = res.data ?? [];
      setQueueList(qs);
      if (qs.length > 0) setSelectedQueueId(qs[0].id);
    });
  }, [projectId]);

  useEffect(() => {
    if (!selectedQueueId) return;
    setLoading(true);
    scheduledApi.list(selectedQueueId).then(setSchedules).finally(() => setLoading(false));
  }, [selectedQueueId]);

  const handleToggle = async (id: string) => {
    await scheduledApi.toggle(id);
    scheduledApi.list(selectedQueueId).then(setSchedules);
  };

  const handleDelete = async (id: string) => {
    if (!confirm("Delete this schedule?")) return;
    await scheduledApi.delete(id);
    scheduledApi.list(selectedQueueId).then(setSchedules);
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const payload = JSON.parse(form.payload);
      await scheduledApi.create(selectedQueueId, { ...form, payload });
      setShowCreate(false);
      scheduledApi.list(selectedQueueId).then(setSchedules);
    } catch (err: any) {
      alert(err.message);
    }
  };

  return (
    <div>
      <div className="page-header">
        <div style={{ flex: 1 }}>
          <h1>Scheduled Jobs</h1>
          <p>Recurring cron-based job schedules</p>
        </div>
        <select className="form-select" style={{ width: 200 }} value={selectedQueueId}
          onChange={(e) => setSelectedQueueId(e.target.value)} id="schedule-queue">
          {queueList.map((q: any) => <option key={q.id} value={q.id}>{q.name}</option>)}
        </select>
        <button className="btn btn-primary" onClick={() => setShowCreate(true)} id="create-schedule-btn">
          <svg width="14" height="14" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true"><path d="M9 1v16M1 9h16" /></svg>
          New Schedule
        </button>
      </div>

      <div className="page-body">
        {loading ? (
          <div className="loading-center"><div className="spinner spinner-lg" /></div>
        ) : schedules.length === 0 ? (
          <div className="empty-state">
            <div className="empty-state-icon">
              <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <rect x="2" y="3" width="14" height="13" rx="2" />
                <path d="M2 7h14M6 1v4M12 1v4" />
              </svg>
            </div>
            <div className="empty-title">No scheduled jobs</div>
            <div className="empty-desc">Create a cron schedule to run jobs automatically on a recurring basis</div>
            <button className="btn btn-primary" style={{ marginTop: "var(--space-4)" }} onClick={() => setShowCreate(true)}>
              Create Schedule
            </button>
          </div>
        ) : (
          <div className="table-container">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Cron Expression</th>
                  <th>Status</th>
                  <th>Last Run</th>
                  <th>Next Run</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {schedules.map((s: any) => (
                  <tr key={s.id}>
                    <td className="primary">{s.name}</td>
                    <td>
                      <code style={{
                        fontFamily: "var(--font-mono)", fontSize: "var(--text-xs)",
                        background: "var(--bg-page)", padding: "2px 8px", borderRadius: 4,
                        color: "var(--accent)"
                      }}>
                        {s.cronExpression}
                      </code>
                    </td>
                    <td>
                      <span className={`badge ${s.enabled ? "running" : "cancelled"}`}>
                        {s.enabled ? "Active" : "Paused"}
                      </span>
                    </td>
                    <td className="mono" style={{ fontSize: "11px" }}>
                      {s.lastRunAt ? new Date(s.lastRunAt).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "Never"}
                    </td>
                    <td className="mono" style={{ fontSize: "11px" }}>
                      {s.nextRunAt ? new Date(s.nextRunAt).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "—"}
                    </td>
                    <td>
                        <div style={{ display: "flex", gap: "var(--space-1)" }}>
                        <button className={`btn btn-sm ${s.enabled ? "btn-secondary" : "btn-success"}`}
                          onClick={() => handleToggle(s.id)} id={`toggle-schedule-${s.id}`}
                          aria-label={s.enabled ? `Pause schedule ${s.name}` : `Resume schedule ${s.name}`}>
                          {s.enabled ? "Pause" : "Resume"}
                        </button>
                        <button className="btn btn-sm btn-danger" onClick={() => handleDelete(s.id)}
                          id={`delete-schedule-${s.id}`} aria-label={`Delete schedule ${s.name}`}>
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
          </div>
        )}
      </div>

      {showCreate && (
        <div className="modal-overlay" onClick={() => setShowCreate(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2 className="modal-title">Create Scheduled Job</h2>
              <button className="btn btn-icon btn-secondary" onClick={() => setShowCreate(false)} aria-label="Close">
                <svg width="16" height="16" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M1 1l16 16M17 1L1 17"/></svg>
              </button>
            </div>
            <form onSubmit={handleCreate}>
              <div className="form-group">
                <label className="form-label">Name *</label>
                <input className="form-input" placeholder="e.g., daily-report" value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })} required id="schedule-name" />
              </div>
              <div className="form-group">
                <label className="form-label">Cron Expression *</label>
                <input className="form-input" placeholder="* * * * *" value={form.cronExpression}
                  onChange={(e) => setForm({ ...form, cronExpression: e.target.value })} required id="schedule-cron" />
                <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-1)", marginTop: "var(--space-2)" }}>
                  {CRON_PRESETS.map((p) => (
                    <button key={p.value} type="button" className={`filter-chip ${form.cronExpression === p.value ? "active" : ""}`}
                      onClick={() => setForm({ ...form, cronExpression: p.value })}>
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="form-group">
                <label className="form-label">Payload (JSON)</label>
                <textarea className="form-textarea" value={form.payload}
                  onChange={(e) => setForm({ ...form, payload: e.target.value })} id="schedule-payload" />
              </div>
              <div className="form-group">
                <label className="form-label">Max Attempts per Run</label>
                <input className="form-input" type="number" min={1} max={10} value={form.maxAttempts}
                  onChange={(e) => setForm({ ...form, maxAttempts: Number(e.target.value) })} id="schedule-max-attempts" />
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setShowCreate(false)}>Cancel</button>
                <button type="submit" className="btn btn-primary" id="create-schedule-submit">Create Schedule</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
