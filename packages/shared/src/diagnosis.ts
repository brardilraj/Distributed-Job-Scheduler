export const FAILURE_CATEGORIES = [
  "timeout",
  "connection",
  "dns",
  "auth",
  "remote_server_error",
  "invalid_payload",
  "missing_handler",
  "worker_crash",
  "unknown",
] as const;
export type FailureCategory = (typeof FAILURE_CATEGORIES)[number];

export interface DiagnosisEvidence {
  /** Short reference shown to the model, for example `log_3fa85f64`. */
  ref: string;
  /** What this record shows. */
  detail: string;
}

/** Evidence after the server has matched each reference to a real record. */
export interface ResolvedEvidence extends DiagnosisEvidence {
  type: "log" | "execution" | "job";
  id: string;
  jobId: string;
}

export interface Diagnosis<E extends DiagnosisEvidence = DiagnosisEvidence> {
  rootCause: string;
  category: FailureCategory;
  isTransient: boolean;
  /** 0 to 1. */
  confidence: number;
  evidence: E[];
  recommendedActions: string[];
  safeToRetry: boolean;
}

/** One entry in the timeline shown while the agent works. */
export interface DiagnosisStep {
  step: number;
  tool: string;
  args: Record<string, unknown>;
  ok: boolean;
  /** One line for people, such as "3 attempts, all failed". */
  summary: string;
  durationMs: number;
}

export type DiagnosisRunStatus = "running" | "succeeded" | "failed";
