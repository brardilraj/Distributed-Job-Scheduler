import { Link, useParams } from "react-router-dom";
import type { JobDetail as Job } from "@job-scheduler/shared";
import type { JobExecution, JobLog } from "@job-scheduler/shared/db";
import { api } from "../api/client";
import { Facts, PageHead, Section } from "../components/Section";
import { ErrorNotice, Loading } from "../components/States";
import { Attempts, JobStatusLabel } from "../components/Status";
import { Json, Timeline } from "../components/Timeline";
import { ago, dateTime, duration } from "../lib/format";
import { useAction, useApi, useHashTarget, useNow } from "../lib/hooks";
import { useProject } from "../lib/session";

export default function JobDetail() {
  const jobId = useParams().jobId!;
  const { canEdit } = useProject();
  const now = useNow();
  const mine = (e: { jobId?: string }) => e.jobId === jobId;
  const job = useApi<Job>(`/api/jobs/${jobId}`, mine);
  const executions = useApi<JobExecution[]>(`/api/jobs/${jobId}/executions`, mine);
  const logs = useApi<JobLog[]>(`/api/jobs/${jobId}/logs`, mine);
  const action = useAction();
  useHashTarget(Boolean(job.data && executions.data && logs.data));

  if (!job.data) return job.error ? <ErrorNotice error={job.error} onRetry={job.reload} /> : <Loading what="the job" />;
  const j = job.data;
  const can = (status: "queued" | "cancelled") => canEdit && j.allowedTransitions.includes(status);
  const act = (method: "POST" | "DELETE", path: string) => action.run(async () => { await api(method, path); job.reload(); });

  return (
    <>
      <PageHead
        title={j.name}
        documentTitle={j.name}
        meta={
          <>
            <JobStatusLabel status={j.status} attempts={j.attemptCount} />
            <Link to={`/jobs?queueId=${j.queueId}`}>{j.queueName}</Link>
            <span className="mono">{j.id}</span>
          </>
        }
      >
        {(j.status === "dead" || j.status === "failed" || j.status === "cancelled") && can("queued") && (
          <button className="button" onClick={() => act("POST", `/api/jobs/${jobId}/retry`)} disabled={action.busy}>Run again</button>
        )}
        {can("cancelled") && (
          <button className="button" onClick={() => act("DELETE", `/api/jobs/${jobId}`)} disabled={action.busy}>Cancel the job</button>
        )}
        {j.dlqId && j.status === "dead" && <Link className="button is-primary" to={`/dlq/${j.dlqId}`}>Diagnose the failure</Link>}
      </PageHead>
      <ErrorNotice error={action.error} />
      {j.errorMessage && j.status !== "completed" && <p className="final-error">{j.errorMessage}</p>}

      <div className="split is-reversed">
        <Section title="Timeline">
          {executions.data && logs.data ? (
            <Timeline job={j} executions={executions.data} logs={logs.data} />
          ) : executions.error || logs.error ? (
            <ErrorNotice error={executions.error ?? logs.error} onRetry={executions.reload} />
          ) : (
            <Loading what="attempts and logs" />
          )}
        </Section>
        <Section title="Job">
          <Facts
            items={[
              ["Attempts", <Attempts key="a" status={j.status} used={j.attemptCount} max={j.maxAttempts} />],
              ["Last duration", duration(j.elapsedMs)],
              ["Created", `${dateTime(j.createdAt)} (${ago(j.createdAt, now)})`],
              ["Due", dateTime(j.runAt)],
              ["Finished", dateTime(j.completedAt ?? (j.status === "queued" ? null : j.failedAt))],
              ["Priority", `${j.priority} (1 runs first)`],
              ...(j.idempotencyKey ? [["Idempotency key", j.idempotencyKey] as [string, string]] : []),
              ...(j.scheduledJobId ? [["Created by", <Link key="s" to="/scheduled">a schedule</Link>] as [string, JSX.Element]] : []),
            ]}
          />
          <Json label="Payload" value={j.payload} />
        </Section>
      </div>
    </>
  );
}
