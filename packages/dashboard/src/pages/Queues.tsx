import { useState } from "react";
import type { Jsonify, QueueSummary } from "@job-scheduler/shared";
import type { RetryPolicyRow } from "@job-scheduler/shared/db";
import { api } from "../api/client";
import { ConfirmButton, Dialog, Field } from "../components/Dialog";
import { PageHead, Section } from "../components/Section";
import { Empty, ErrorNotice, Loading } from "../components/States";
import { Status } from "../components/Status";
import { Table, type Column } from "../components/Table";
import { count, duration, plural } from "../lib/format";
import { useAction, useApi } from "../lib/hooks";
import { useProject } from "../lib/session";

type Queue = Jsonify<QueueSummary>;
type Policy = Jsonify<RetryPolicyRow>;

export default function Queues() {
  const { id, canEdit, canAdmin } = useProject();
  const queues = useApi<QueueSummary[]>(`/api/projects/${id}/queues`, () => true);
  const policies = useApi<RetryPolicyRow[]>(`/api/projects/${id}/retry-policies`);
  const [editing, setEditing] = useState<Queue | "new" | null>(null);
  const action = useAction();

  const toggle = (q: Queue) =>
    action.run(async () => {
      await api("POST", `/api/queues/${q.id}/${q.paused ? "resume" : "pause"}`);
      queues.reload();
    });

  const columns: Column<Queue>[] = [
    { label: "Queue", render: (q) => q.name },
    { label: "State", render: (q) => (q.paused ? <Status tone="warn" shape="alert">Paused</Status> : <Status tone="ok" shape="dot">Open</Status>) },
    { label: "Active", render: (q) => <Load active={q.stats.claimed + q.stats.running} limit={q.concurrencyLimit} /> },
    { label: "Waiting", align: "end", render: (q) => count(q.stats.queued + q.stats.scheduled) },
    { label: "Completed", align: "end", render: (q) => count(q.stats.completed) },
    { label: "Failed", align: "end", render: (q) => count(q.stats.failed + q.stats.dead) },
    { label: "Priority", align: "end", render: (q) => q.priority },
    { label: "Retry policy", render: (q) => q.retryPolicy?.name ?? "default" },
    ...(canEdit
      ? [{
          label: "Actions", actions: true,
          render: (q: Queue) => (
            <>
              <button className="button" disabled={action.busy} onClick={() => toggle(q)}>{q.paused ? "Resume" : "Pause"}</button>
              {canAdmin && <button className="button" onClick={() => setEditing(q)} aria-label={`Edit ${q.name}`}>Edit</button>}
            </>
          ),
        }]
      : []),
  ];
  return (
    <>
      <PageHead title="Queues" documentTitle="Queues" meta="Queues with a lower priority number are served first.">
        {canAdmin && <button className="button is-primary" onClick={() => setEditing("new")}>New queue</button>}
      </PageHead>
      <ErrorNotice error={action.error ?? queues.error} />
      {!queues.data ? !queues.error && <Loading what="queues" />
        : queues.data.length === 0 ? <Empty title="No queues yet"><p>Jobs need a queue to wait in.</p></Empty>
        : <Table caption="Queues" rows={queues.data} rowKey={(q) => q.id} columns={columns} href={(q) => `/jobs?queueId=${q.id}`} />}

      <Section title="Retry policies">
        {policies.data?.length ? (
          <Table
            caption="Retry policies"
            rows={policies.data}
            rowKey={(p) => p.id}
            columns={[
              { label: "Policy", render: (p) => p.name },
              { label: "Attempts", align: "end", render: (p) => p.maxAttempts },
              { label: "Wait between attempts", render: describePolicy },
              { label: "Used by", render: (p) => plural(queues.data?.filter((q) => q.retryPolicyId === p.id).length ?? 0, "queue") },
            ]}
          />
        ) : <p className="state">None yet. Queues use the default: 3 attempts, waiting 1 s and then twice as long each time.</p>}
      </Section>
      {editing && (
        <QueueDialog
          projectId={id}
          queue={editing === "new" ? null : editing}
          policies={policies.data ?? []}
          onClose={() => setEditing(null)}
          onSaved={queues.reload}
        />
      )}
    </>
  );
}

function describePolicy(p: Policy): string {
  const growth = { fixed: "every time", linear: "longer by the same amount each time", exponential: `times ${p.multiplier} each time` }[p.strategy];
  const cap = p.strategy === "fixed" ? "" : `, at most ${duration(p.maxDelayMs)}`;
  return `${duration(p.initialDelayMs)}, ${growth}${cap}${p.jitter ? ", with jitter" : ""}`;
}

function Load({ active, limit }: { active: number; limit: number }) {
  return (
    <span className="load">
      <span className="meter" aria-hidden="true"><i style={{ width: `${Math.min(100, (active / limit) * 100)}%` }} /></span>
      <span className="num">{active}/{limit}</span>
    </span>
  );
}

function QueueDialog({ projectId, queue, policies, onClose, onSaved }: { projectId: string; queue: Queue | null; policies: Policy[]; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({
    name: queue?.name ?? "",
    description: queue?.description ?? "",
    priority: String(queue?.priority ?? 5),
    concurrencyLimit: String(queue?.concurrencyLimit ?? 5),
    retryPolicyId: queue?.retryPolicyId ?? "",
    deadLetterQueueEnabled: queue?.deadLetterQueueEnabled ?? true,
  });
  const bind = (key: "name" | "description" | "priority" | "concurrencyLimit" | "retryPolicyId") => ({
    value: form[key],
    onChange: (e: { target: { value: string } }) => setForm((f) => ({ ...f, [key]: e.target.value })),
  });
  const save = async () => {
    const body = {
      ...form,
      description: form.description || null,
      priority: Number(form.priority),
      concurrencyLimit: Number(form.concurrencyLimit),
      retryPolicyId: form.retryPolicyId || null,
    };
    await (queue ? api("PUT", `/api/queues/${queue.id}`, body) : api("POST", `/api/projects/${projectId}/queues`, body));
    onSaved();
  };
  return (
    <Dialog title={queue ? `Edit ${queue.name}` : "New queue"} submitLabel={queue ? "Save" : "Create the queue"} onSubmit={save} onClose={onClose}>
      <Field label="Name" hint="Lower case letters, digits, hyphens and underscores."><input {...bind("name")} required pattern="[a-z0-9_\-]+" maxLength={100} /></Field>
      <Field label="Description"><input {...bind("description")} maxLength={500} /></Field>
      <div className="field-row">
        <Field label="Priority" hint="1 is served first."><input {...bind("priority")} type="number" min={1} max={10} required /></Field>
        <Field label="Jobs at the same time"><input {...bind("concurrencyLimit")} type="number" min={1} max={1000} required /></Field>
      </div>
      <Field label="Retry policy">
        <select {...bind("retryPolicyId")}>
          <option value="">Default</option>
          {policies.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </Field>
      <label className="check">
        <input type="checkbox" checked={form.deadLetterQueueEnabled} onChange={(e) => setForm((f) => ({ ...f, deadLetterQueueEnabled: e.target.checked }))} />
        Keep jobs that fail for good as dead letters
      </label>
      {queue && (
        <div>
          <ConfirmButton
            label="Delete the queue"
            title={`Delete ${queue.name}?`}
            onConfirm={async () => { await api("DELETE", `/api/queues/${queue.id}`); onSaved(); onClose(); }}
          >
            <p>This deletes its {plural(queue.stats.total, "job")} with all attempts, logs and dead letters. It cannot be undone.</p>
          </ConfirmButton>
        </div>
      )}
    </Dialog>
  );
}
