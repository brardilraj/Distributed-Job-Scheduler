// Response types shared by the API and the dashboard. Row types come from the
// database schema, so a column change shows up as a type error in the UI.
import type * as t from "./db/schema";
import type { FailureCategory, Diagnosis, ResolvedEvidence } from "./diagnosis";
import type { JobStatus, OrgRole } from "./status";

/** What a value looks like after JSON: dates become ISO strings. */
export type Jsonify<T> = T extends Date
  ? string
  : T extends (infer U)[]
    ? Jsonify<U>[]
    : T extends object
      ? { [K in keyof T]: Jsonify<T[K]> }
      : T;

export interface Pagination {
  page: number;
  limit: number;
  total: number;
  pages: number;
}
export interface Paginated<T> {
  data: T[];
  pagination: Pagination;
}

export interface SessionUser {
  id: string;
  email: string;
  name: string;
}
export interface AuthResponse {
  token: string;
  user: SessionUser;
}

export type OrgSummary = Pick<t.Organization, "id" | "name" | "slug"> & { role: OrgRole };
export type ProjectSummary = Pick<t.Project, "id" | "name" | "slug" | "description" | "apiKeyPrefix" | "createdAt">;
export interface OrgMember {
  user: { id: string; email: string; name: string };
  role: OrgRole;
  joinedAt: Date | null;
}

export type JobCounts = Record<JobStatus, number> & { total: number };

export type QueueSummary = t.Queue & { stats: JobCounts; retryPolicy: t.RetryPolicyRow | null };

export type JobListItem = Pick<
  t.Job,
  | "id"
  | "queueId"
  | "name"
  | "status"
  | "priority"
  | "attemptCount"
  | "maxAttempts"
  | "runAt"
  | "createdAt"
  | "startedAt"
  | "completedAt"
  | "failedAt"
  | "elapsedMs"
  | "errorMessage"
> & { queueName: string };

export type JobDetail = t.Job & {
  queueName: string;
  dlqId: string | null;
  allowedTransitions: JobStatus[];
};

/** `lost` means the heartbeat stopped without a clean shutdown. */
export type WorkerState = "online" | "stopped" | "lost";
export type WorkerSummary = t.Worker & { state: WorkerState };

export interface DlqListItem {
  id: string;
  jobId: string;
  jobName: string;
  queueId: string;
  queueName: string;
  attemptCount: number;
  finalError: string | null;
  reason: string;
  reviewed: boolean;
  requeuedAt: Date | null;
  movedAt: Date | null;
  /** Category from the latest successful AI diagnosis, if there is one. */
  diagnosedCategory: FailureCategory | null;
}
export type DlqDetail = DlqListItem & {
  finalStack: string | null;
  payload: Record<string, unknown>;
  jobStatus: JobStatus;
};

export type DiagnosisRunView = Omit<t.DiagnosisRun, "projectId" | "requestedBy">;
/** Pattern matching, not AI. Computed on request and never stored. */
export interface RuleBasedDiagnosis {
  source: "rule_based";
  matchedRule: string;
  /** No confidence: a pattern either matched or it did not. */
  output: Omit<Diagnosis<ResolvedEvidence>, "confidence">;
}

export type ScheduleSummary = t.ScheduledJob & { queueName: string };

export interface ThroughputPoint {
  hour: Date;
  completed: number;
  failed: number;
}

export interface StuckJob {
  id: string;
  name: string;
  queueName: string;
  status: JobStatus;
  since: Date;
  reason: "worker_lost" | "running_long" | "waiting_long";
}

export interface Overview {
  generatedAt: Date;
  windowHours: number;
  attention: {
    failingQueues: {
      id: string;
      name: string;
      failed: number;
      finished: number;
      lastError: string | null;
    }[];
    stuckJobs: StuckJob[];
    lostWorkers: { id: string; hostname: string; lastHeartbeat: Date | null; heldJobs: number }[];
    deadLetters: {
      unreviewed: number;
      inWindow: number;
      /** The same job failing with the same error is one problem, however often it happened. */
      groups: { newestId: string; jobName: string; queueName: string; finalError: string | null; count: number; lastAt: Date | null }[];
    };
    pausedQueues: { id: string; name: string; waiting: number }[];
  };
  totals: JobCounts;
  window: { completed: number; failed: number; p50Ms: number | null; p95Ms: number | null };
  workers: { online: number; busySlots: number; totalSlots: number };
  throughput: ThroughputPoint[];
  recentJobs: JobListItem[];
}

export interface Metrics {
  windowHours: number;
  jobs: JobCounts;
  window: {
    completed: number;
    failed: number;
    avgMs: number | null;
    p50Ms: number | null;
    p95Ms: number | null;
    p99Ms: number | null;
  };
  throughput: ThroughputPoint[];
  queues: { id: string; name: string; completed: number; failed: number; p95Ms: number | null }[];
  topErrors: { signature: string; count: number; example: string; lastSeen: Date }[];
}

export interface AgentStatus {
  available: boolean;
  model: string;
  promptVersion: string;
}

export interface ApiError {
  error: string;
  message: string;
  details?: { field: string; message: string }[];
}
