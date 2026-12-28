import { useState } from "react";
import type { Jsonify, QueueSummary } from "@job-scheduler/shared";
import { api } from "../api/client";
import { Dialog, Field, parseJsonObject } from "./Dialog";

interface Props {
  queues: Jsonify<QueueSummary>[];
  onClose: () => void;
  onCreated: (jobId: string) => void;
}

export function NewJobDialog({ queues, onClose, onCreated }: Props) {
  const [kind, setKind] = useState<"http" | "json">("http");
  const [form, setForm] = useState({
    queueId: queues[0]?.id ?? "", label: "", url: "", method: "POST", body: "", name: "", payload: "{}", delay: "0", maxAttempts: "",
  });
  const bind = (key: keyof typeof form) => ({
    value: form[key],
    onChange: (e: { target: { value: string } }) => setForm((f) => ({ ...f, [key]: e.target.value })),
  });

  const submit = async () => {
    const label = form.label.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    const name = kind === "http" ? (label ? `http-request:${label}` : "http-request") : form.name.trim();
    const payload =
      kind === "http"
        ? { url: form.url, method: form.method, ...(form.body.trim() ? { body: parseJsonObject(form.body, "Body") } : {}) }
        : parseJsonObject(form.payload, "Payload");
    const delay = Number(form.delay);
    const job = await api<{ id: string }>("POST", `/api/queues/${form.queueId}/jobs`, {
      name,
      payload,
      ...(form.maxAttempts ? { maxAttempts: Number(form.maxAttempts) } : {}),
      ...(delay > 0 ? { runAt: new Date(Date.now() + delay * 1000).toISOString() } : {}),
    });
    onCreated(job.id);
  };

  return (
    <Dialog title="New job" submitLabel="Create the job" onSubmit={submit} onClose={onClose}>
      <div className="segmented" role="group" aria-label="Kind of job">
        <button type="button" aria-pressed={kind === "http"} onClick={() => setKind("http")}>HTTP request</button>
        <button type="button" aria-pressed={kind === "json"} onClick={() => setKind("json")}>Custom job</button>
      </div>
      <Field label="Queue">
        <select {...bind("queueId")} required>
          {queues.map((q) => <option key={q.id} value={q.id}>{q.name}</option>)}
        </select>
      </Field>
      {kind === "http" ? (
        <>
          <Field label="Label" hint="Optional. The job is then called http-request:your-label."><input {...bind("label")} maxLength={100} /></Field>
          <div className="field-row">
            <Field label="Method">
              <select {...bind("method")}>{["GET", "POST", "PUT", "PATCH", "DELETE"].map((m) => <option key={m}>{m}</option>)}</select>
            </Field>
            <Field label="URL"><input {...bind("url")} type="url" required placeholder="https://" /></Field>
          </div>
          <Field label="Body" hint="Optional JSON object."><textarea {...bind("body")} rows={3} spellCheck={false} /></Field>
        </>
      ) : (
        <>
          <Field label="Name" hint="A worker needs a handler for this name."><input {...bind("name")} required maxLength={200} /></Field>
          <Field label="Payload"><textarea {...bind("payload")} rows={5} spellCheck={false} /></Field>
        </>
      )}
      <div className="field-row">
        <Field label="Start after (seconds)"><input {...bind("delay")} type="number" min={0} /></Field>
        <Field label="Attempts" hint="Empty: from the queue."><input {...bind("maxAttempts")} type="number" min={1} max={20} /></Field>
      </div>
    </Dialog>
  );
}
