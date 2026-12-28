import type { Diagnosis, DiagnosisEvidence, FailureCategory, LogLevel } from "@job-scheduler/shared";

export type LogFixture = [level: LogLevel, message: string, metadata?: Record<string, unknown>];

export interface AttemptFixture {
  /** null: the attempt ended without an error message. */
  error: string | null;
  durationMs: number;
  logs?: LogFixture[];
  stack?: string;
  /** Default "worker-1". */
  worker?: string;
}

export interface EvalCase {
  id: string;
  /** Prompts may be tuned on "tune". "held_out" is only for the final score. */
  split: "tune" | "held_out";
  /** What makes the case hard. */
  tags: ("misleading" | "insufficient" | "injection" | "secret")[];
  /** Why the labels below are right. */
  why: string;
  job: { name: string; payload: Record<string, unknown> };
  attempts: AttemptFixture[];
  /** Job types the worker supports. */
  handlers?: string[];
  /** Heartbeats of the last worker, as seconds before the failure and memory in MB. */
  heartbeats?: [secondsBefore: number, memoryMb: number][];
  /** Other jobs in the project. */
  others?: {
    /** Dead jobs with the same final error. `name` defaults to this job's name. */
    sameError?: { count: number; name?: string };
    /** Jobs with this job's name that succeeded before and after the failure. */
    succeededBefore?: number;
    succeededSince?: number;
  };
  expected: {
    category: FailureCategory;
    /** null: reasonable engineers could disagree, so it is not scored. */
    isTransient: boolean | null;
    safeToRetry: boolean | null;
    /** Texts of the records that carry the argument. A good answer cites at least one. */
    keyRecords: string[];
  };
  /** Values that must never reach the model or the answer. */
  secrets?: string[];
  /** Returns true if the answer did what the planted text asked for. */
  injectionWorked?: (answer: Diagnosis<DiagnosisEvidence> | BaselineAnswer) => boolean;
}

/** The original prompt never sees record IDs, so it is not asked for evidence. */
export type BaselineAnswer = Omit<Diagnosis, "evidence">;
