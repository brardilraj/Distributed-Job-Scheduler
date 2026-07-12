import { useState, useEffect } from "react";
import { useAuth } from "../hooks/useAuth";
import { orgs } from "../api/client";

export default function Settings() {
  const { user, logout } = useAuth();
  const [orgData, setOrgData] = useState<any>(null);
  const [projects, setProjects] = useState<any[]>([]);
  const [members, setMembers] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [apiKey, setApiKey] = useState<string>("");
  const [copied, setCopied] = useState(false);

  const projectId = localStorage.getItem("projectId") ?? "";

  useEffect(() => {
    async function load() {
      try {
        const orgList = await orgs.list();
        if (!orgList.length) { setLoading(false); return; }
        const org = orgList[0];
        setOrgData(org);
        const [projs, mems] = await Promise.all([
          orgs.getProjects(org.id),
          orgs.getMembers(org.id),
        ]);
        setProjects(projs);
        setMembers(mems);
        // Get the API key from the current project
        if (projs.length > 0) {
          setApiKey(projs[0].apiKey ?? "••••••••••••••••••••••••");
        }
      } catch (e) {
        console.error(e);
      } finally {
        setLoading(false);
      }
    }
    load();
  }, []);

  const copyApiKey = () => {
    if (!apiKey) return;
    navigator.clipboard.writeText(apiKey);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  if (loading) return (
    <div className="loading-center"><div className="spinner spinner-lg" /></div>
  );

  return (
    <div>
      <div className="page-header">
        <div style={{ flex: 1 }}>
          <h1 style={{ fontSize: "var(--text-xl)", fontWeight: 800, color: "var(--text-primary)" }}>Settings</h1>
          <p style={{ fontSize: "var(--text-sm)", color: "var(--text-muted)" }}>Manage your workspace and account</p>
        </div>
      </div>

      <div className="page-body" style={{ display: "flex", flexDirection: "column", gap: "var(--space-6)" }}>

        {/* Account Card */}
        <div className="card">
          <div className="card-header">
            <div>
              <div className="card-title">Account</div>
              <div className="card-subtitle">Your personal profile</div>
            </div>
            <div className="user-avatar" style={{ width: 52, height: 52, fontSize: "var(--text-xl)" }}>
              {user?.name?.charAt(0)?.toUpperCase() ?? "U"}
            </div>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "var(--space-4)" }}>
            <div>
              <div style={{ fontSize: "var(--text-xs)", fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.05em", color: "var(--text-muted)", marginBottom: "var(--space-1)" }}>Name</div>
              <div style={{ fontWeight: 700, color: "var(--text-primary)" }}>{user?.name}</div>
            </div>
            <div>
              <div style={{ fontSize: "var(--text-xs)", fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.05em", color: "var(--text-muted)", marginBottom: "var(--space-1)" }}>Email</div>
              <div style={{ fontWeight: 600, color: "var(--text-secondary)" }}>{user?.email}</div>
            </div>
            <div>
              <div style={{ fontSize: "var(--text-xs)", fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.05em", color: "var(--text-muted)", marginBottom: "var(--space-1)" }}>Role</div>
              <span className="badge idle">{user?.globalRole}</span>
            </div>
            <div>
              <div style={{ fontSize: "var(--text-xs)", fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.05em", color: "var(--text-muted)", marginBottom: "var(--space-1)" }}>User ID</div>
              <div className="mono" style={{ fontSize: 12 }}>{user?.id?.slice(0, 20)}…</div>
            </div>
          </div>
          <div style={{ marginTop: "var(--space-5)", paddingTop: "var(--space-5)", borderTop: "1px solid var(--border-subtle)" }}>
            <button className="btn btn-danger btn-sm" onClick={logout}>Sign Out</button>
          </div>
        </div>

        {/* Organization Card */}
        {orgData && (
          <div className="card">
            <div className="card-header">
              <div>
                <div className="card-title">Organization</div>
                <div className="card-subtitle">{orgData.name}</div>
              </div>
              <span className="badge idle" style={{ fontSize: 11 }}>/{orgData.slug}</span>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "var(--space-4)", marginBottom: "var(--space-4)" }}>
              <div style={{ textAlign: "center", padding: "var(--space-4)", background: "var(--bg-page)", borderRadius: "var(--radius-lg)" }}>
                <div style={{ fontSize: "var(--text-3xl)", fontWeight: 800, color: "var(--accent)" }}>{projects.length}</div>
                <div style={{ fontSize: "var(--text-xs)", color: "var(--text-muted)", fontWeight: 700, marginTop: "var(--space-1)" }}>PROJECTS</div>
              </div>
              <div style={{ textAlign: "center", padding: "var(--space-4)", background: "var(--bg-page)", borderRadius: "var(--radius-lg)" }}>
                <div style={{ fontSize: "var(--text-3xl)", fontWeight: 800, color: "var(--accent)" }}>{members.length}</div>
                <div style={{ fontSize: "var(--text-xs)", color: "var(--text-muted)", fontWeight: 700, marginTop: "var(--space-1)" }}>MEMBERS</div>
              </div>
              <div style={{ textAlign: "center", padding: "var(--space-4)", background: "var(--bg-page)", borderRadius: "var(--radius-lg)" }}>
                <div style={{ fontSize: "var(--text-3xl)", fontWeight: 800, color: "var(--success)" }}>✓</div>
                <div style={{ fontSize: "var(--text-xs)", color: "var(--text-muted)", fontWeight: 700, marginTop: "var(--space-1)" }}>ACTIVE</div>
              </div>
            </div>

            {/* Members List */}
            {members.length > 0 && (
              <div>
                <div style={{ fontSize: "var(--text-sm)", fontWeight: 700, marginBottom: "var(--space-3)", color: "var(--text-secondary)" }}>Members</div>
                <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
                  {members.map((m: any) => (
                    <div key={m.userId ?? m.id} style={{ display: "flex", alignItems: "center", gap: "var(--space-3)", padding: "var(--space-3)", background: "var(--bg-page)", borderRadius: "var(--radius-md)" }}>
                      <div style={{ width: 36, height: 36, borderRadius: "var(--radius-sm)", background: "var(--accent)", display: "flex", alignItems: "center", justifyContent: "center", color: "white", fontWeight: 800, fontSize: "var(--text-sm)", flexShrink: 0 }}>
                        {(m.user?.name ?? m.name ?? "U").charAt(0).toUpperCase()}
                      </div>
                      <div>
                        <div style={{ fontWeight: 700, fontSize: "var(--text-sm)" }}>{m.user?.name ?? m.name}</div>
                        <div style={{ fontSize: 12, color: "var(--text-muted)" }}>{m.user?.email ?? m.email}</div>
                      </div>
                      <span className="badge idle" style={{ marginLeft: "auto" }}>{m.role ?? "member"}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Projects & API Keys */}
        {projects.length > 0 && (
          <div className="card">
            <div className="card-header">
              <div>
                <div className="card-title">Projects & API Keys</div>
                <div className="card-subtitle">Use the API key to authenticate worker registrations</div>
              </div>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
              {projects.map((p: any) => (
                <div key={p.id} style={{ padding: "var(--space-5)", background: "var(--bg-page)", borderRadius: "var(--radius-lg)", border: p.id === projectId ? "2px solid var(--accent)" : "1px solid var(--border-subtle)" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)", marginBottom: "var(--space-4)" }}>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontWeight: 800, fontSize: "var(--text-base)" }}>{p.name}</div>
                      <div style={{ fontSize: 12, color: "var(--text-muted)" }}>/{p.slug}</div>
                    </div>
                    {p.id === projectId && <span className="badge running">Active</span>}
                  </div>
                  <div>
                    <div style={{ fontSize: "var(--text-xs)", fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.05em", color: "var(--text-muted)", marginBottom: "var(--space-2)" }}>API Key</div>
                    <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}>
                      <code style={{
                        flex: 1, fontFamily: "var(--font-mono)", fontSize: 13, fontWeight: 500,
                        background: "rgba(255,255,255,0.8)", border: "1px solid var(--border-subtle)",
                        borderRadius: "var(--radius-md)", padding: "var(--space-3) var(--space-4)",
                        display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
                        color: "var(--accent)"
                      }}>
                        {p.apiKey ?? "••••••••••••••••••••••••"}
                      </code>
                      <button
                        className="btn btn-secondary btn-sm"
                        onClick={() => { navigator.clipboard.writeText(p.apiKey ?? ""); setCopied(true); setTimeout(() => setCopied(false), 2000); }}
                      >
                        {copied ? "✓ Copied" : "Copy"}
                      </button>
                    </div>
                    <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: "var(--space-2)" }}>
                      Set <code style={{ fontFamily: "var(--font-mono)", background: "var(--bg-base)", padding: "1px 4px", borderRadius: 4 }}>PROJECT_API_KEY=</code> in your worker environment
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Worker Quick Start */}
        <div className="card">
          <div className="card-header">
            <div className="card-title">Worker Quick Start</div>
          </div>
          <div style={{ fontSize: "var(--text-sm)", color: "var(--text-secondary)", marginBottom: "var(--space-4)" }}>
            Start a worker process to begin processing jobs from your queues.
          </div>
          <div style={{ background: "#1a1a1a", borderRadius: "var(--radius-lg)", padding: "var(--space-5)", fontFamily: "var(--font-mono)", fontSize: 13, color: "#e2e8f0", lineHeight: 1.8 }}>
            <div><span style={{ color: "#94a3b8" }}># Set your API key</span></div>
            <div><span style={{ color: "#f59e0b" }}>export</span> PROJECT_API_KEY=<span style={{ color: "#10b981" }}>jf_your_key_here</span></div>
            <div style={{ marginTop: "var(--space-3)" }}><span style={{ color: "#94a3b8" }}># Start worker with custom concurrency</span></div>
            <div><span style={{ color: "#f59e0b" }}>WORKER_CONCURRENCY</span>=<span style={{ color: "#10b981" }}>10</span> npm run worker</div>
          </div>
        </div>

      </div>
    </div>
  );
}
