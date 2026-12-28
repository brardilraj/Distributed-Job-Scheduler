import { useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import type { AgentStatus, DiagnosisRunView, DlqDetail, JobDetail } from "@job-scheduler/shared";
import type { JobExecution, JobLog } from "@job-scheduler/shared/db";
import { api } from "../api/client";
import { DiagnosisPanel } from "../components/Diagnosis";
import { PageHead, Section } from "../components/Section";
import { ErrorNotice, Loading } from "../components/States";
import { JobStatusLabel } from "../components/Status";
import { Json, Timeline } from "../components/Timeline";
import { ago, plural } from "../lib/format";
import { useAction, useApi, useHashTarget, useNow } from "../lib/hooks";
import { useProject } from "../lib/session";

export default function DeadLetterDetail() {
  const dlqId = useParams().dlqId!;
  const { canEdit } = useProject();
  const now = useNow();
  const entry = useApi<DlqDetail>(`/api/dlq/${dlqId}`, (e) => e.dlqId === dlqId || e.type.startsWith("job."));
  const runs = useApi<DiagnosisRunView[]>(`/api/dlq/${dlqId}/diagnoses`, (e) => e.type === "diagnosis.updated" && e.dlqId === dlqId);
  const agent = useApi<AgentStatus>("/api/agent/status");
  const action = useAction();
  const [selected, setSelected] = useState<string | null>(null);
  const run = runs.data?.find((r) => r.id === selected) ?? runs.data?.[0];
  const evidence = run?.output?.evidence;
  const citations = useMemo(() => new Map((evidence ?? []).map((e, i) => [e.id, i + 1])), [evidence]);

  if (!entry.data) return entry.error ? <ErrorNotice error={entry.error} onRetry={entry.reload} /> : <Loading what="the failure" />;
  const d = entry.data;
  const replay = () => action.run(async () => { await api("POST", `/api/dlq/${dlqId}/retry`); entry.reload(); });
  const review = () => action.run(async () => { await api("POST", `/api/dlq/${dlqId}/discard`); entry.reload(); });

  return (
    <>
      <PageHead
        title={d.jobName}
        documentTitle={`${d.jobName} failed`}
        meta={
          <>
            <JobStatusLabel status={d.jobStatus} />
            <span>{d.queueName}</span>
            <span>failed {ago(d.movedAt, now)} after {plural(d.attemptCount, "attempt")}</span>
            <Link to={`/jobs/${d.jobId}`}>Open the job</Link>
          </>
        }
      >
        {canEdit && d.jobStatus === "dead" && (
          <>
            <button className="button" onClick={replay} disabled={action.busy}>Replay the job</button>
            {!d.reviewed && <button className="button" onClick={review} disabled={action.busy}>Mark as reviewed</button>}
          </>
        )}
      </PageHead>
      <ErrorNotice error={action.error} />
      {d.requeuedAt && <p className="notice">Replayed {ago(d.requeuedAt, now)}. The job is now {d.jobStatus}.</p>}
      <p className="final-error">{d.finalError ?? "No error message was recorded."}</p>

      <div className="split">
        <Section title="Diagnosis">
          <DiagnosisPanel dlqId={dlqId} jobId={d.jobId} runs={runs} agent={agent} run={run} onSelect={setSelected} />
        </Section>
        <Section title="Attempts and logs">
          <Records jobId={d.jobId} citations={citations} />
          <Json label="Payload" value={d.payload} />
        </Section>
      </div>
    </>
  );
}

function Records({ jobId, citations }: { jobId: string; citations: Map<string, number> }) {
  const mine = (e: { jobId?: string }) => e.jobId === jobId;
  const job = useApi<JobDetail>(`/api/jobs/${jobId}`, mine);
  const executions = useApi<JobExecution[]>(`/api/jobs/${jobId}/executions`, mine);
  const logs = useApi<JobLog[]>(`/api/jobs/${jobId}/logs`, mine);
  const error = job.error ?? executions.error ?? logs.error;
  const ready = Boolean(job.data && executions.data && logs.data);
  useHashTarget(ready);
  if (!job.data || !executions.data || !logs.data) return error ? <ErrorNotice error={error} onRetry={job.reload} /> : <Loading what="attempts and logs" />;
  return (
    <div id={`job-${jobId}`} tabIndex={-1}>
      <Timeline job={job.data} executions={executions.data} logs={logs.data} citations={citations} />
    </div>
  );
}
