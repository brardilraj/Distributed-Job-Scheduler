import { Suspense, useEffect, useRef, useState } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import type { DlqListItem, Paginated } from "@job-scheduler/shared";
import { count } from "../lib/format";
import { useApi } from "../lib/hooks";
import { useLive } from "../lib/live";
import { useProject, useSession } from "../lib/session";
import { useTheme } from "../lib/theme";
import { Loading } from "./States";

const LINKS = [
  ["/overview", "Overview"],
  ["/dlq", "Dead letters"],
  ["/jobs", "Jobs"],
  ["/queues", "Queues"],
  ["/workers", "Workers"],
  ["/scheduled", "Schedules"],
  ["/analytics", "Analytics"],
  ["/settings", "Settings"],
] as const;

export default function Shell() {
  const project = useProject();
  const { projects, selectProject } = useSession();
  const { connected } = useLive();
  const { theme, setTheme } = useTheme();
  const { pathname } = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const deadLetters = useApi<Paginated<DlqListItem>>(
    `/api/projects/${project.id}/dlq?limit=1`,
    (e) => e.type === "job.dead" || e.type === "dlq.updated" || e.type === "job.requeued" || e.type === "job.recovered"
  );
  const open = deadLetters.data?.pagination.total ?? 0;

  useEffect(() => setMenuOpen(false), [pathname]);
  useEffect(() => {
    if (!menuOpen) return;
    const close = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setMenuOpen(false);
      menuButton.current?.focus();
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [menuOpen]);

  return (
    <div className="shell">
      <a className="skip-link" href="#main">Skip to content</a>
      <header className="masthead">
        <span className="brand">
          <img src="/favicon.svg" alt="" width={22} height={22} /> JobFlow
        </span>
        <button
          ref={menuButton}
          className="button menu-button"
          aria-expanded={menuOpen}
          aria-controls="navigation"
          onClick={() => setMenuOpen((o) => !o)}
        >
          {menuOpen ? "Close" : "Menu"}
        </button>
      </header>

      <div id="navigation" className={`sidebar ${menuOpen ? "is-open" : ""}`}>
        {projects.length > 1 ? (
          <label className="project">
            <span className="visually-hidden">Project</span>
            <select value={project.id} onChange={(e) => selectProject(e.target.value)}>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>{p.orgName}: {p.name}</option>
              ))}
            </select>
          </label>
        ) : (
          <p className="project">{project.name}</p>
        )}
        <nav aria-label="Main">
          {LINKS.map(([to, label]) => (
            <NavLink key={to} to={to}>
              {label}
              {to === "/dlq" && open > 0 && (
                <span className="nav-count">{count(open)}<span className="visually-hidden"> to review</span></span>
              )}
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-foot">
          <span className={connected ? "live" : "live is-off"} role="status">
            {connected ? "Live" : "Reconnecting"}
          </span>
          <button className="text-button" onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>
            {theme === "dark" ? "Light" : "Dark"} theme
          </button>
        </div>
      </div>

      <main id="main" tabIndex={-1}>
        <Suspense fallback={<Loading what="the page" />}>
          <Outlet />
        </Suspense>
      </main>
    </div>
  );
}
