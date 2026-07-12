const API_URL = import.meta.env.VITE_API_URL ?? "";

class ApiError extends Error {
  constructor(public status: number, message: string, public details?: unknown) {
    super(message);
    this.name = "ApiError";
  }
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = localStorage.getItem("token");
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(options.headers as Record<string, string>),
  };
  if (token) headers["Authorization"] = `Bearer ${token}`;

  const res = await fetch(`${API_URL}${path}`, { ...options, headers });

  if (res.status === 401) {
    localStorage.removeItem("token");
    localStorage.removeItem("user");
    window.location.href = "/login";
    throw new ApiError(401, "Unauthorized");
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.message ?? "Request failed", data.details);
  return data as T;
}

// ── Auth ──────────────────────────────────────────────────────────────────
export const auth = {
  login: (email: string, password: string) =>
    request<{ token: string; user: any }>("/api/auth/login", { method: "POST", body: JSON.stringify({ email, password }) }),

  register: (email: string, password: string, name: string, orgName?: string) =>
    request<{ token: string; user: any }>("/api/auth/register", { method: "POST", body: JSON.stringify({ email, password, name, orgName }) }),

  me: () => request<any>("/api/auth/me"),
};

// ── Organizations ─────────────────────────────────────────────────────────
export const orgs = {
  list: () => request<any[]>("/api/orgs"),
  create: (data: { name: string; slug: string }) =>
    request<any>("/api/orgs", { method: "POST", body: JSON.stringify(data) }),
  getProjects: (orgId: string) => request<any[]>(`/api/orgs/${orgId}/projects`),
  createProject: (orgId: string, data: any) =>
    request<any>(`/api/orgs/${orgId}/projects`, { method: "POST", body: JSON.stringify(data) }),
  getMembers: (orgId: string) => request<any[]>(`/api/orgs/${orgId}/members`),
  addMember: (orgId: string, data: any) =>
    request<any>(`/api/orgs/${orgId}/members`, { method: "POST", body: JSON.stringify(data) }),
};

// ── Queues ────────────────────────────────────────────────────────────────
export const queues = {
  list: (projectId: string) => request<any>(`/api/projects/${projectId}/queues`),
  get: (queueId: string) => request<any>(`/api/queues/${queueId}`),
  create: (projectId: string, data: any) =>
    request<any>(`/api/projects/${projectId}/queues`, { method: "POST", body: JSON.stringify(data) }),
  update: (queueId: string, data: any) =>
    request<any>(`/api/queues/${queueId}`, { method: "PUT", body: JSON.stringify(data) }),
  delete: (queueId: string) =>
    request<void>(`/api/queues/${queueId}`, { method: "DELETE" }),
  pause: (queueId: string) =>
    request<any>(`/api/queues/${queueId}/pause`, { method: "POST", body: "{}" }),
  resume: (queueId: string) =>
    request<any>(`/api/queues/${queueId}/resume`, { method: "POST", body: "{}" }),
  stats: (queueId: string, window = 24) =>
    request<any>(`/api/queues/${queueId}/stats?window=${window}`),
  retryPolicies: (projectId: string) => request<any[]>(`/api/projects/${projectId}/retry-policies`),
  createRetryPolicy: (projectId: string, data: any) =>
    request<any>(`/api/projects/${projectId}/retry-policies`, { method: "POST", body: JSON.stringify(data) }),
};

// ── Jobs ──────────────────────────────────────────────────────────────────
export const jobs = {
  list: (queueId: string, params: Record<string, string> = {}) => {
    const qs = new URLSearchParams(params).toString();
    return request<any>(`/api/queues/${queueId}/jobs?${qs}`);
  },
  get: (jobId: string) => request<any>(`/api/jobs/${jobId}`),
  create: (queueId: string, data: any) =>
    request<any>(`/api/queues/${queueId}/jobs`, { method: "POST", body: JSON.stringify(data) }),
  createDelayed: (queueId: string, data: any) =>
    request<any>(`/api/queues/${queueId}/jobs/delayed`, { method: "POST", body: JSON.stringify(data) }),
  createBatch: (queueId: string, data: any) =>
    request<any>(`/api/queues/${queueId}/jobs/batch`, { method: "POST", body: JSON.stringify(data) }),
  cancel: (jobId: string) =>
    request<void>(`/api/jobs/${jobId}`, { method: "DELETE" }),
  retry: (jobId: string) =>
    request<any>(`/api/jobs/${jobId}/retry`, { method: "POST", body: "{}" }),
  logs: (jobId: string) => request<any[]>(`/api/jobs/${jobId}/logs`),
  executions: (jobId: string) => request<any[]>(`/api/jobs/${jobId}/executions`),
};

// ── Workers ───────────────────────────────────────────────────────────────
export const workers = {
  list: (projectId: string) => request<any[]>(`/api/projects/${projectId}/workers`),
  get: (workerId: string) => request<any>(`/api/workers/${workerId}`),
};

// ── DLQ ───────────────────────────────────────────────────────────────────
export const dlq = {
  list: (projectId: string, params: Record<string, string> = {}) => {
    const qs = new URLSearchParams(params).toString();
    return request<any>(`/api/projects/${projectId}/dlq?${qs}`);
  },
  retry: (dlqId: string) => request<any>(`/api/dlq/${dlqId}/retry`, { method: "POST", body: "{}" }),
  discard: (dlqId: string) => request<any>(`/api/dlq/${dlqId}/discard`, { method: "POST", body: "{}" }),
  aiSummary: (dlqId: string) => request<{ summary: string; cached: boolean }>(`/api/dlq/${dlqId}/ai-summary`),
};

// ── Scheduled ─────────────────────────────────────────────────────────────
export const scheduled = {
  list: (queueId: string) => request<any[]>(`/api/queues/${queueId}/scheduled`),
  create: (queueId: string, data: any) =>
    request<any>(`/api/queues/${queueId}/scheduled`, { method: "POST", body: JSON.stringify(data) }),
  update: (id: string, data: any) =>
    request<any>(`/api/scheduled/${id}`, { method: "PUT", body: JSON.stringify(data) }),
  delete: (id: string) => request<void>(`/api/scheduled/${id}`, { method: "DELETE" }),
  toggle: (id: string) => request<any>(`/api/scheduled/${id}/toggle`, { method: "POST", body: "{}" }),
};

// ── Metrics ───────────────────────────────────────────────────────────────
export const metrics = {
  project: (projectId: string, window = 24) =>
    request<any>(`/api/projects/${projectId}/metrics?window=${window}`),
  health: (projectId: string) =>
    request<any>(`/api/projects/${projectId}/health`),
};

export { ApiError };
