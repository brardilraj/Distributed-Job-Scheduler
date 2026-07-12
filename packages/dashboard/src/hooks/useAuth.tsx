import { createContext, useContext, useState, useEffect, ReactNode } from "react";
import { auth, orgs } from "../api/client";

interface AuthUser {
  id: string;
  email: string;
  name: string;
  globalRole: string;
}

interface AuthContextValue {
  user: AuthUser | null;
  token: string | null;
  login: (email: string, password: string) => Promise<void>;
  register: (email: string, password: string, name: string, orgName?: string) => Promise<void>;
  logout: () => void;
  isLoading: boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

/** Fetches the user's projectId from the API and caches it in localStorage. */
async function seedProjectId(): Promise<string | null> {
  try {
    const orgList = await orgs.list();
    if (!orgList.length) return null;
    const projects = await orgs.getProjects(orgList[0].id);
    if (!projects.length) return null;
    const pid = projects[0].id;
    localStorage.setItem("projectId", pid);
    return pid;
  } catch {
    return null;
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    const savedToken = localStorage.getItem("token");
    const savedUser = localStorage.getItem("user");
    if (savedToken && savedUser) {
      setToken(savedToken);
      setUser(JSON.parse(savedUser));
      // Re-seed projectId on page reload in case it was cleared
      if (!localStorage.getItem("projectId")) {
        seedProjectId().catch(console.error);
      }
    }
    setIsLoading(false);
  }, []);

  const login = async (email: string, password: string) => {
    // Clear stale project data before logging in
    localStorage.removeItem("projectId");
    const res = await auth.login(email, password);
    setToken(res.token);
    setUser(res.user);
    localStorage.setItem("token", res.token);
    localStorage.setItem("user", JSON.stringify(res.user));
    // Seed projectId immediately so pages don't spin
    await seedProjectId();
  };

  const register = async (email: string, password: string, name: string, orgName?: string) => {
    // Clear stale project data before registering
    localStorage.removeItem("projectId");
    const res = await auth.register(email, password, name, orgName);
    setToken(res.token);
    setUser(res.user);
    localStorage.setItem("token", res.token);
    localStorage.setItem("user", JSON.stringify(res.user));
    // Seed projectId immediately — backend just created org+project+queue
    await seedProjectId();
  };

  const logout = () => {
    setUser(null);
    setToken(null);
    localStorage.removeItem("token");
    localStorage.removeItem("user");
    localStorage.removeItem("projectId");
    window.location.href = "/login";
  };

  return (
    <AuthContext.Provider value={{ user, token, login, register, logout, isLoading }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
