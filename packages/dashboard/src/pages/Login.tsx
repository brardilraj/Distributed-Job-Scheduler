import { useState } from "react";
import { useAuth } from "../hooks/useAuth";

type Mode = "login" | "register";

// SVG Icons
const IcoLogo = () => (
  <svg width="28" height="28" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
    <path d="M10 2L3 7v6l7 5 7-5V7L10 2zm0 2.5L15 8v4l-5 3.5L5 12V8l5-3.5z" />
    <circle cx="10" cy="10" r="2.5" />
  </svg>
);

const IcoEye = ({ show }: { show: boolean }) => show ? (
  <svg width="16" height="16" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M1 9s3-6 8-6 8 6 8 6-3 6-8 6-8-6-8-6z" />
    <circle cx="9" cy="9" r="2.5" />
  </svg>
) : (
  <svg width="16" height="16" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M1 1l16 16M7.4 7.5a2.5 2.5 0 003.1 3.1M5 5.2C2.5 6.8 1 9 1 9s3 6 8 6c1.8 0 3.4-.6 4.8-1.5M13 12.8C15.5 11.2 17 9 17 9s-3-6-8-6c-.8 0-1.6.1-2.3.3" />
  </svg>
);

const IcoUser = () => (
  <svg width="16" height="16" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="9" cy="6" r="3.5" />
    <path d="M1.5 16.5c0-4 3.4-7 7.5-7s7.5 3 7.5 7" />
  </svg>
);

const IcoMail = () => (
  <svg width="16" height="16" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="1" y="4" width="16" height="11" rx="2" />
    <path d="M1 6l8 5.5L17 6" />
  </svg>
);

const IcoLock = () => (
  <svg width="16" height="16" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="8" width="12" height="9" rx="2" />
    <path d="M6 8V5.5a3 3 0 016 0V8" />
    <circle cx="9" cy="13" r="1.2" fill="currentColor" stroke="none" />
  </svg>
);

export default function Login() {
  const { login, register } = useAuth();
  const [mode, setMode] = useState<Mode>("login");
  const [name, setName]         = useState("");
  const [email, setEmail]       = useState("");
  const [password, setPassword] = useState("");
  const [showPw, setShowPw]     = useState(false);
  const [error, setError]       = useState("");
  const [loading, setLoading]   = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      if (mode === "login") {
        await login(email, password);
      } else {
        if (!name.trim()) { setError("Name is required"); setLoading(false); return; }
        await register(name, email, password);
      }
    } catch (err: any) {
      setError(err.message ?? "Something went wrong. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={{
      minHeight: "100vh",
      background: "linear-gradient(135deg, #F1F5F9 0%, #E2E8F0 50%, #F1F5F9 100%)",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      padding: "var(--space-4)",
      fontFamily: "var(--font-sans)",
    }}>
      {/* Background grid pattern */}
      <div style={{
        position: "fixed", inset: 0, zIndex: 0,
        backgroundImage: "radial-gradient(circle, #CBD5E1 1px, transparent 1px)",
        backgroundSize: "28px 28px",
        opacity: 0.4,
        pointerEvents: "none",
      }} aria-hidden="true" />

      <div style={{
        position: "relative", zIndex: 1,
        width: "100%", maxWidth: "420px",
      }}>
        {/* Brand header */}
        <div style={{ textAlign: "center", marginBottom: "var(--space-8)" }}>
          <div style={{
            width: 64, height: 64,
            background: "var(--accent)",
            borderRadius: "var(--radius-xl)",
            display: "flex", alignItems: "center", justifyContent: "center",
            margin: "0 auto var(--space-4)",
            color: "white",
            boxShadow: "var(--shadow-accent)",
          }}>
            <IcoLogo />
          </div>
          <h1 style={{ fontSize: "var(--text-2xl)", fontWeight: 800, color: "var(--text-primary)", letterSpacing: "-0.03em" }}>
            JobFlow
          </h1>
          <p style={{ fontSize: "var(--text-sm)", color: "var(--text-muted)", marginTop: "var(--space-1)", fontWeight: 500 }}>
            Distributed Job Scheduling Platform
          </p>
        </div>

        {/* Card */}
        <div style={{
          background: "var(--bg-card)",
          borderRadius: "var(--radius-2xl)",
          border: "1px solid var(--border-subtle)",
          boxShadow: "var(--shadow-xl)",
          overflow: "hidden",
        }}>
          {/* Tab switcher */}
          <div style={{
            display: "flex",
            background: "#F8FAFC",
            borderBottom: "1px solid var(--border-subtle)",
            padding: "var(--space-1)",
            gap: "2px",
          }}>
            {(["login", "register"] as Mode[]).map((m) => (
              <button
                key={m}
                onClick={() => { setMode(m); setError(""); }}
                style={{
                  flex: 1,
                  padding: "var(--space-2) var(--space-4)",
                  borderRadius: "var(--radius-md)",
                  border: "none",
                  background: mode === m ? "var(--bg-card)" : "transparent",
                  color: mode === m ? "var(--accent)" : "var(--text-muted)",
                  fontWeight: mode === m ? 700 : 500,
                  fontSize: "var(--text-sm)",
                  cursor: "pointer",
                  transition: "all var(--duration-fast) var(--duration-base) var(--ease-default)",
                  boxShadow: mode === m ? "var(--shadow-xs)" : "none",
                  fontFamily: "var(--font-sans)",
                }}
              >
                {m === "login" ? "Sign In" : "Create Account"}
              </button>
            ))}
          </div>

          {/* Form body */}
          <form onSubmit={handleSubmit} style={{ padding: "var(--space-8)" }}>
            {mode === "register" && (
              <div className="form-group">
                <label className="form-label" htmlFor="reg-name">Full Name</label>
                <div style={{ position: "relative" }}>
                  <span style={{ position: "absolute", left: 12, top: "50%", transform: "translateY(-50%)", color: "var(--text-disabled)" }}>
                    <IcoUser />
                  </span>
                  <input
                    id="reg-name"
                    className="form-input"
                    type="text"
                    placeholder="Alex Johnson"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    required
                    autoComplete="name"
                    style={{ paddingLeft: 40 }}
                  />
                </div>
              </div>
            )}

            <div className="form-group">
              <label className="form-label" htmlFor="auth-email">Email Address</label>
              <div style={{ position: "relative" }}>
                <span style={{ position: "absolute", left: 12, top: "50%", transform: "translateY(-50%)", color: "var(--text-disabled)" }}>
                  <IcoMail />
                </span>
                <input
                  id="auth-email"
                  className="form-input"
                  type="email"
                  placeholder="you@company.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  autoComplete="email"
                  style={{ paddingLeft: 40 }}
                />
              </div>
            </div>

            <div className="form-group">
              <label className="form-label" htmlFor="auth-password">Password</label>
              <div style={{ position: "relative" }}>
                <span style={{ position: "absolute", left: 12, top: "50%", transform: "translateY(-50%)", color: "var(--text-disabled)" }}>
                  <IcoLock />
                </span>
                <input
                  id="auth-password"
                  className="form-input"
                  type={showPw ? "text" : "password"}
                  placeholder="Minimum 8 characters"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  minLength={8}
                  autoComplete={mode === "login" ? "current-password" : "new-password"}
                  style={{ paddingLeft: 40, paddingRight: 44 }}
                />
                <button
                  type="button"
                  onClick={() => setShowPw((p) => !p)}
                  aria-label={showPw ? "Hide password" : "Show password"}
                  style={{
                    position: "absolute", right: 12, top: "50%", transform: "translateY(-50%)",
                    background: "none", border: "none", cursor: "pointer",
                    color: "var(--text-muted)", padding: "var(--space-1)", borderRadius: "var(--radius-sm)",
                    display: "flex", alignItems: "center",
                    transition: "color var(--transition)",
                  }}
                >
                  <IcoEye show={showPw} />
                </button>
              </div>
            </div>

            {error && (
              <div
                role="alert"
                style={{
                  marginBottom: "var(--space-4)",
                  padding: "var(--space-3) var(--space-4)",
                  background: "rgba(220,38,38,0.07)",
                  border: "1px solid rgba(220,38,38,0.2)",
                  borderRadius: "var(--radius-md)",
                  color: "var(--danger)",
                  fontSize: "var(--text-sm)",
                  fontWeight: 600,
                }}
              >
                {error}
              </div>
            )}

            <button
              type="submit"
              className="btn btn-primary btn-lg"
              disabled={loading}
              style={{ width: "100%", marginTop: "var(--space-2)" }}
            >
              {loading ? (
                <>
                  <div className="spinner" style={{ width: 16, height: 16, borderWidth: 2 }} aria-hidden="true" />
                  {mode === "login" ? "Signing in…" : "Creating account…"}
                </>
              ) : (
                mode === "login" ? "Sign In" : "Create Account"
              )}
            </button>

            {mode === "login" && (
              <div style={{ marginTop: "var(--space-4)", paddingTop: "var(--space-4)", borderTop: "1px solid var(--border-subtle)" }}>
                <p style={{ fontSize: "var(--text-xs)", color: "var(--text-muted)", textAlign: "center", marginBottom: "var(--space-3)", fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.05em" }}>
                  Quick Access
                </p>
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ width: "100%" }}
                  onClick={() => {
                    setEmail("demo@jobflow.dev");
                    setPassword("Jf#Demo2024!");
                  }}
                >
                  Use Demo Credentials
                </button>
              </div>
            )}
          </form>
        </div>

        <p style={{ textAlign: "center", marginTop: "var(--space-6)", fontSize: "var(--text-xs)", color: "var(--text-muted)" }}>
          Distributed Job Scheduling Platform · All data is scoped to your account
        </p>
      </div>
    </div>
  );
}
