import type { JobStatus, WorkerState } from "@job-scheduler/shared";

export type Tone = "ok" | "bad" | "warn" | "info" | "idle";
type Shape = "check" | "cross" | "dot" | "ring" | "half" | "clock" | "dash" | "alert";

/** Each status has its own shape, so it can be told apart without colour. */
const SHAPES: Record<Shape, JSX.Element> = {
  check: <path d="M2.5 6.5 5 9l4.5-6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />,
  cross: <path d="m3 3 6 6m0-6-6 6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />,
  dot: <circle cx="6" cy="6" r="3.5" fill="currentColor" />,
  ring: <circle cx="6" cy="6" r="3.7" fill="none" stroke="currentColor" strokeWidth="1.6" />,
  half: <><circle cx="6" cy="6" r="4" fill="none" stroke="currentColor" strokeWidth="1.6" /><path d="M6 2a4 4 0 0 1 0 8z" fill="currentColor" /></>,
  clock: <path d="M6 1.8a4.2 4.2 0 1 0 0 8.4 4.2 4.2 0 0 0 0-8.4M6 3.8V6l1.6 1" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />,
  dash: <path d="M2.8 6h6.4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />,
  alert: <path d="M6 2v4.6M6 9.4v.1" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />,
};

export function Status({ tone, shape, children }: { tone: Tone; shape: Shape; children: React.ReactNode }) {
  return (
    <span className={`status is-${tone}`}>
      <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">{SHAPES[shape]}</svg>
      {children}
    </span>
  );
}

const JOB: Record<JobStatus, [Tone, Shape, string]> = {
  queued: ["idle", "ring", "Queued"],
  scheduled: ["idle", "clock", "Scheduled"],
  claimed: ["info", "half", "Claimed"],
  running: ["info", "half", "Running"],
  completed: ["ok", "check", "Completed"],
  failed: ["bad", "cross", "Failed"],
  dead: ["bad", "cross", "Dead"],
  cancelled: ["idle", "dash", "Cancelled"],
};
/** A queued job that has already failed once is waiting for a retry. */
export function JobStatusLabel({ status, attempts = 0 }: { status: JobStatus; attempts?: number }) {
  if (status === "queued" && attempts > 0) return <Status tone="warn" shape="clock">Retrying</Status>;
  const [tone, shape, label] = JOB[status];
  return <Status tone={tone} shape={shape}>{label}</Status>;
}
export const jobStatusName = (status: JobStatus): string => JOB[status][2];

const WORKER: Record<WorkerState, [Tone, Shape, string]> = {
  online: ["ok", "dot", "Online"],
  stopped: ["idle", "dash", "Stopped"],
  lost: ["bad", "cross", "Lost"],
};
export function WorkerStateLabel({ state }: { state: WorkerState }) {
  const [tone, shape, label] = WORKER[state];
  return <Status tone={tone} shape={shape}>{label}</Status>;
}

/** Above this, single marks are too small to count. */
const MAX_MARKS = 8;

/** The attempt rail in its smallest form: one mark for each allowed attempt. */
export function Attempts({ status, used, max }: { status: JobStatus; used: number; max: number }) {
  const last = status === "completed" ? "ok" : status === "running" ? "info" : "bad";
  return (
    <span className="attempts">
      {max <= MAX_MARKS && (
        <span className="attempt-marks" aria-hidden="true">
          {Array.from({ length: max }, (_, i) => (
            <i key={i} className={i >= used ? "" : i === used - 1 ? `is-${last}` : "is-bad"} />
          ))}
        </span>
      )}
      <span className="num">{used}/{max}<span className="visually-hidden"> attempts used</span></span>
    </span>
  );
}
