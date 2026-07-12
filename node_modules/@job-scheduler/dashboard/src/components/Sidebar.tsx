import { NavLink, useNavigate } from "react-router-dom";
import { useAuth } from "../hooks/useAuth";

interface SidebarProps {
  dlqCount?: number;
  wsConnected?: boolean;
}

// SVG Icons — no emojis, proper 18x18 viewBox
const Icons = {
  overview: (
    <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <rect x="1" y="1" width="7" height="7" rx="1.5" />
      <rect x="10" y="1" width="7" height="7" rx="1.5" />
      <rect x="1" y="10" width="7" height="7" rx="1.5" />
      <rect x="10" y="10" width="7" height="7" rx="1.5" />
    </svg>
  ),
  queues: (
    <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2 5h14M2 9h10M2 13h7" />
    </svg>
  ),
  jobs: (
    <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="9" cy="9" r="7" />
      <path d="M9 5v4l3 2" />
    </svg>
  ),
  workers: (
    <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <rect x="2" y="4" width="14" height="10" rx="2" />
      <path d="M6 4V3M12 4V3M2 8h14" />
    </svg>
  ),
  scheduled: (
    <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <rect x="2" y="3" width="14" height="13" rx="2" />
      <path d="M2 7h14M6 1v4M12 1v4" />
    </svg>
  ),
  dlq: (
    <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 1L1 16h16L9 1z" />
      <path d="M9 7v4M9 13v.5" />
    </svg>
  ),
  analytics: (
    <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2 13l4-4 3 3 4-5 3 3" />
      <path d="M2 16h14" />
    </svg>
  ),
  settings: (
    <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="9" cy="9" r="2.5" />
      <path d="M9 1v2M9 15v2M1 9h2M15 9h2M3.1 3.1l1.4 1.4M13.5 13.5l1.4 1.4M14.9 3.1l-1.4 1.4M4.5 13.5l-1.4 1.4" />
    </svg>
  ),
  logout: (
    <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M7 2H3a1 1 0 00-1 1v12a1 1 0 001 1h4M12 13l4-4-4-4M16 9H7" />
    </svg>
  ),
  logo: (
    <svg viewBox="0 0 20 20" fill="currentColor">
      <path d="M10 2L3 7v6l7 5 7-5V7L10 2zm0 2.5L15 8v4l-5 3.5L5 12V8l5-3.5z" />
      <circle cx="10" cy="10" r="2.5" />
    </svg>
  ),
};

const navItems = [
  { to: "/overview",   icon: Icons.overview,   label: "Overview" },
  { to: "/queues",     icon: Icons.queues,     label: "Queues" },
  { to: "/jobs",       icon: Icons.jobs,       label: "Job Explorer" },
  { to: "/workers",    icon: Icons.workers,    label: "Workers" },
  { to: "/scheduled",  icon: Icons.scheduled,  label: "Scheduled" },
  { to: "/dlq",        icon: Icons.dlq,        label: "Dead Letter",  badgeProp: "dlq" },
  { to: "/analytics",  icon: Icons.analytics,  label: "Analytics" },
];

export default function Sidebar({ dlqCount = 0, wsConnected = false }: SidebarProps) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const initials = user?.name?.slice(0, 2).toUpperCase() ?? "JF";

  return (
    <aside className="sidebar">
      {/* Brand */}
      <div className="sidebar-brand" style={{ cursor: "default" }}>
        <div className="sidebar-brand-icon">
          {Icons.logo}
        </div>
        <div>
          <div className="sidebar-brand-name">JobFlow</div>
          <div className="sidebar-brand-tagline">Distributed Scheduler</div>
        </div>
      </div>

      {/* Navigation */}
      <nav className="sidebar-nav" role="navigation" aria-label="Main navigation">
        <div className="sidebar-section-label">Main</div>
        {navItems.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            className={({ isActive }) => `nav-item ${isActive ? "active" : ""}`}
            aria-label={item.label}
          >
            <span className="nav-item-icon" aria-hidden="true">{item.icon}</span>
            <span>{item.label}</span>
            {item.badgeProp === "dlq" && dlqCount > 0 && (
              <span className="nav-item-badge" aria-label={`${dlqCount} dead letter items`}>
                {dlqCount > 99 ? "99+" : dlqCount}
              </span>
            )}
          </NavLink>
        ))}

        <div className="sidebar-section-label" style={{ marginTop: "8px" }}>Workspace</div>
        <NavLink to="/settings" className={({ isActive }) => `nav-item ${isActive ? "active" : ""}`}>
          <span className="nav-item-icon" aria-hidden="true">{Icons.settings}</span>
          <span>Settings</span>
        </NavLink>
      </nav>

      {/* Footer */}
      <div className="sidebar-footer">
        {/* WS Status */}
        <div className="sidebar-ws-status" aria-live="polite">
          <div className={`ws-dot ${wsConnected ? "online" : "offline"}`} aria-hidden="true" />
          <span>{wsConnected ? "Live updates" : "Reconnecting…"}</span>
        </div>

        {/* User */}
        <div
          className="sidebar-user"
          onClick={() => navigate("/settings")}
          role="button"
          tabIndex={0}
          aria-label="Go to settings"
          onKeyDown={(e) => e.key === "Enter" && navigate("/settings")}
          style={{ cursor: "pointer" }}
        >
          <div className="user-avatar" aria-hidden="true">{initials}</div>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div className="user-name truncate">{user?.name ?? "User"}</div>
            <div className="user-role">{user?.globalRole ?? "member"}</div>
          </div>
        </div>

        {/* Logout */}
        <button
          onClick={logout}
          className="nav-item"
          style={{ marginTop: "4px", color: "rgba(248,113,113,0.8)" }}
          aria-label="Sign out"
        >
          <span className="nav-item-icon" aria-hidden="true">{Icons.logout}</span>
          <span>Sign out</span>
        </button>
      </div>
    </aside>
  );
}
