/** Postgres NOTIFY channel that carries every live update. */
export const EVENT_CHANNEL = "jobflow_events";

export type JobFlowEventType =
  | "job.created"
  | "job.started"
  | "job.completed"
  | "job.retrying"
  | "job.failed"
  | "job.dead"
  | "job.requeued"
  | "job.recovered"
  | "job.cancelled"
  | "batch.created"
  | "batch.updated"
  | "queue.updated"
  | "worker.updated"
  | "dlq.updated"
  | "diagnosis.updated";

/**
 * Events carry IDs and status only, never payloads or errors. Clients refetch
 * what they need, so access control stays in the REST API. It also keeps every
 * message far below NOTIFY's 8000 byte limit.
 */
export interface JobFlowEvent {
  type: JobFlowEventType;
  projectId: string;
  queueId?: string;
  jobId?: string;
  batchId?: string;
  workerId?: string;
  dlqId?: string;
  runId?: string;
}
