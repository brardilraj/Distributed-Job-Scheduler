export const JOB_STATUSES = [
  "queued",
  "scheduled",
  "claimed",
  "running",
  "completed",
  "failed",
  "dead",
  "cancelled",
] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

/** Statuses that occupy a queue's concurrency slot. */
export const ACTIVE_JOB_STATUSES = ["claimed", "running"] as const satisfies readonly JobStatus[];

/**
 * Terminal failures. `dead` has a dead letter entry. `failed` is the same
 * outcome on a queue whose dead letter queue is switched off.
 */
export const FAILED_JOB_STATUSES = ["failed", "dead"] as const satisfies readonly JobStatus[];

/** Every status change the system allows. Anything else is rejected. */
export const JOB_TRANSITIONS: Record<JobStatus, readonly JobStatus[]> = {
  scheduled: ["queued", "cancelled"],
  queued: ["claimed", "cancelled"],
  claimed: ["running", "queued"],
  running: ["completed", "queued", "failed", "dead"],
  completed: [],
  failed: ["queued"],
  dead: ["queued"],
  cancelled: ["queued"],
};

/** Statuses from which `target` can be reached, for use in a conditional UPDATE. */
export function statusesThatCanBecome(target: JobStatus): JobStatus[] {
  return JOB_STATUSES.filter((from) => JOB_TRANSITIONS[from].includes(target));
}

export const WORKER_STATUSES = ["idle", "busy", "draining", "offline"] as const;
export type WorkerStatus = (typeof WORKER_STATUSES)[number];

export const ORG_ROLES = ["viewer", "member", "admin", "owner"] as const;
export type OrgRole = (typeof ORG_ROLES)[number];

export type LogLevel = "debug" | "info" | "warn" | "error";
