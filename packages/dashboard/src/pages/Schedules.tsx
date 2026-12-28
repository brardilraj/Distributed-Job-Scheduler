import { useState } from "react";
import type { Jsonify, QueueSummary, ScheduleSummary } from "@job-scheduler/shared";
import { api } from "../api/client";
import { ConfirmButton, Dialog, Field, parseJsonObject } from "../components/Dialog";
import { PageHead } from "../components/Section";
import { Empty, ErrorNotice, Loading } from "../components/States";
import { Status } from "../components/Status";
import { Table, type Column } from "../components/Table";
import { ago, dateTime } from "../lib/format";
import { useAction, useApi, useNow } from "../lib/hooks";
import { useProject } from "../lib/session";

type Schedule = Jsonify<ScheduleSummary>;

export default function Schedules() {
  const { id, canEdit } = useProject();
  const now = useNow();
  const list = useApi<ScheduleSummary[]>(`/api/projects/${id}/scheduled`, (e) => e.type === "job.created");
  const queues = useApi<QueueSummary[]>(`/api/projects/${id}/queues`);
  const [editing, setEditing] = useState<Schedule | "new" | null>(null);
  const action = useAction();
  const toggle = (s: Schedule) => action.run(async () => { await api("POST", `/api/scheduled/${s.id}/toggle`); list.reload(); });

  const columns: Column<Schedule>[] = [
    { label: "Schedule", render: (s) => s.name },
    { label: "State", render: (s) => (s.enabled ? <Status tone="ok" shape="dot">On</Status> : <Status tone="idle" shape="dash">Off</Status>) },
    { label: "Queue", render: (s) => s.queueName },
    { label: "Cron", render: (s) => <><span className="mono">{s.cronExpression}</span> <span className="muted">{s.timezone}</span></> },
    { label: "Next run", align: "end", render: (s) => (s.enabled ? <span title={dateTime(s.nextRunAt)}>{ago(s.nextRunAt, now)}</span> : "–") },
    { label: "Last run", align: "end", render: (s) => ago(s.lastRunAt, now) },
    ...(canEdit
      ? [{
          label: "Actions", actions: true,
          render: (s: Schedule) => (
            <>
              <button className="button" disabled={action.busy} onClick={() => toggle(s)} aria-label={`Turn ${s.name} ${s.enabled ? "off" : "on"}`}>Turn {s.enabled ? "off" : "on"}</button>
              <button className="button" onClick={() => setEditing(s)} aria-label={`Edit ${s.name}`}>Edit</button>
            </>
          ),
        }]
      : []),
  ];
  return (
    <>
      <PageHead title="Schedules" documentTitle="Schedules" meta="Each schedule adds a job to its queue when it is due.">
        {canEdit && <button className="button is-primary" onClick={() => setEditing("new")}>New schedule</button>}
      </PageHead>
      <ErrorNotice error={action.error ?? list.error} />
      {!list.data ? !list.error && <Loading what="schedules" />
        : list.data.length === 0 ? <Empty title="No schedules yet"><p>Use one for work that repeats, such as a nightly report.</p></Empty>
        : <Table caption="Schedules" rows={list.data} rowKey={(s) => s.id} columns={columns} />}
      {editing && queues.data && (
        <ScheduleDialog schedule={editing === "new" ? null : editing} queues={queues.data} onClose={() => setEditing(null)} onSaved={list.reload} />
      )}
    </>
  );
}

const TIMEZONES = Intl.supportedValuesOf("timeZone");

function ScheduleDialog({ schedule, queues, onClose, onSaved }: { schedule: Schedule | null; queues: Jsonify<QueueSummary>[]; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({
    name: schedule?.name ?? "http-request:",
    queueId: schedule?.queueId ?? queues[0]?.id ?? "",
    cronExpression: schedule?.cronExpression ?? "0 * * * *",
    timezone: schedule?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    payload: JSON.stringify(schedule?.payload ?? { url: "https://", method: "GET" }, null, 2),
  });
  const bind = (key: keyof typeof form) => ({
    value: form[key],
    onChange: (e: { target: { value: string } }) => setForm((f) => ({ ...f, [key]: e.target.value })),
  });
  const save = async () => {
    const { queueId, ...fields } = form;
    const body = { ...fields, payload: parseJsonObject(form.payload, "Payload") };
    await (schedule ? api("PUT", `/api/scheduled/${schedule.id}`, body) : api("POST", `/api/queues/${queueId}/scheduled`, body));
    onSaved();
  };
  return (
    <Dialog title={schedule ? `Edit ${schedule.name}` : "New schedule"} submitLabel={schedule ? "Save" : "Create the schedule"} onSubmit={save} onClose={onClose}>
      <Field label="Job name" hint="http-request, or http-request:your-label, for HTTP jobs."><input {...bind("name")} required maxLength={200} /></Field>
      <Field label="Queue">
        <select {...bind("queueId")} disabled={schedule !== null} required>
          {queues.map((q) => <option key={q.id} value={q.id}>{q.name}</option>)}
        </select>
      </Field>
      <div className="field-row">
        <Field label="Cron" hint="Minute, hour, day, month, weekday."><input {...bind("cronExpression")} className="mono" required /></Field>
        <Field label="Timezone">
          <input {...bind("timezone")} list="timezones" required />
          <datalist id="timezones">{TIMEZONES.map((z) => <option key={z} value={z} />)}</datalist>
        </Field>
      </div>
      <Field label="Payload"><textarea {...bind("payload")} rows={5} spellCheck={false} /></Field>
      {schedule && (
        <div>
          <ConfirmButton
            label="Delete the schedule"
            title={`Delete ${schedule.name}?`}
            onConfirm={async () => { await api("DELETE", `/api/scheduled/${schedule.id}`); onSaved(); onClose(); }}
          >
            <p>No more jobs will be created from it. Jobs that exist already are kept.</p>
          </ConfirmButton>
        </div>
      )}
    </Dialog>
  );
}
