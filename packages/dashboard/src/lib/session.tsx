import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { AuthResponse, Jsonify, OrgRole, OrgSummary, ProjectSummary, SessionUser } from "@job-scheduler/shared";
import { api, setSignedOutHandler, tokenStore } from "../api/client";

export type Project = Jsonify<ProjectSummary> & { orgId: string; orgName: string; role: OrgRole };

interface Session {
  status: "loading" | "signed_out" | "ready" | "error";
  error: Error | null;
  user: SessionUser | null;
  projects: Project[];
  project: Project | null;
  selectProject: (id: string) => void;
  /** Loads the user and their projects again. */
  reload: () => Promise<void>;
  signIn: (path: "/api/auth/login" | "/api/auth/register", body: object) => Promise<void>;
  signOut: () => void;
}

const Context = createContext<Session | null>(null);
const PROJECT_KEY = "jobflow.project";

export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<Pick<Session, "status" | "error" | "user" | "projects">>({
    status: tokenStore.get() ? "loading" : "signed_out",
    error: null,
    user: null,
    projects: [],
  });
  const [projectId, setProjectId] = useState(() => localStorage.getItem(PROJECT_KEY));

  const signOut = useCallback(() => {
    tokenStore.clear();
    setState({ status: "signed_out", error: null, user: null, projects: [] });
  }, []);

  const reload = useCallback(async () => {
    try {
      const [user, orgs] = await Promise.all([
        api<SessionUser>("GET", "/api/auth/me"),
        api<OrgSummary[]>("GET", "/api/orgs"),
      ]);
      const projects = await Promise.all(
        orgs.map(async (org) => {
          const list = await api<Jsonify<ProjectSummary>[]>("GET", `/api/orgs/${org.id}/projects`);
          return list.map((p) => ({ ...p, orgId: org.id, orgName: org.name, role: org.role }));
        })
      );
      setState({ status: "ready", error: null, user, projects: projects.flat() });
    } catch (err) {
      if (tokenStore.get()) setState((s) => ({ ...s, status: "error", error: err as Error }));
    }
  }, []);

  useEffect(() => {
    setSignedOutHandler(signOut);
    if (tokenStore.get()) void reload();
  }, [reload, signOut]);

  const signIn = useCallback<Session["signIn"]>(
    async (path, body) => {
      const { token } = await api<AuthResponse>("POST", path, body);
      tokenStore.set(token);
      setState((s) => ({ ...s, status: "loading" }));
      await reload();
    },
    [reload]
  );

  const selectProject = useCallback((id: string) => {
    localStorage.setItem(PROJECT_KEY, id);
    setProjectId(id);
  }, []);

  const value = useMemo<Session>(() => {
    const project = state.projects.find((p) => p.id === projectId) ?? state.projects[0] ?? null;
    return { ...state, project, selectProject, reload, signIn, signOut };
  }, [state, projectId, selectProject, reload, signIn, signOut]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useSession(): Session {
  const session = useContext(Context);
  if (!session) throw new Error("useSession needs a SessionProvider");
  return session;
}

/** The selected project and what the user may do in it. Only for signed-in pages. */
export function useProject(): Project & { canEdit: boolean; canAdmin: boolean } {
  const { project } = useSession();
  if (!project) throw new Error("useProject needs a selected project");
  return {
    ...project,
    canEdit: project.role !== "viewer",
    canAdmin: project.role === "admin" || project.role === "owner",
  };
}
