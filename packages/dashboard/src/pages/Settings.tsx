import { useState } from "react";
import type { AgentStatus, Jsonify, OrgMember } from "@job-scheduler/shared";
import { api } from "../api/client";
import { ConfirmButton, Dialog, Field } from "../components/Dialog";
import { Facts, PageHead, Section } from "../components/Section";
import { ErrorNotice, Loading } from "../components/States";
import { Status } from "../components/Status";
import { Table } from "../components/Table";
import { dateTime } from "../lib/format";
import { useApi } from "../lib/hooks";
import { useProject, useSession } from "../lib/session";
import { useTheme, type ThemeChoice } from "../lib/theme";

export default function Settings() {
  const { user, signOut } = useSession();
  const project = useProject();
  const { choice, setTheme } = useTheme();
  const agent = useApi<AgentStatus>("/api/agent/status");
  return (
    <>
      <PageHead title="Settings" documentTitle="Settings">
        <button className="button" onClick={signOut}>Sign out</button>
      </PageHead>
      <div className="split">
        <Section title="Project">
          <Facts items={[["Name", project.name], ["Organisation", project.orgName], ["Your role", project.role], ["Project ID", <span key="id" className="mono">{project.id}</span>]]} />
        </Section>
        <Section title="Account">
          <Facts items={[["Name", user!.name], ["Email", user!.email]]} />
          <Field label="Theme">
            <select value={choice} onChange={(e) => setTheme(e.target.value as ThemeChoice)}>
              <option value="system">Same as the system</option>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </select>
          </Field>
        </Section>
      </div>
      <ApiKey />
      <Section title="AI diagnosis">
        {agent.data ? (
          <Facts
            items={[
              ["State", agent.data.available ? <Status key="s" tone="ok" shape="dot">On</Status> : <Status key="s" tone="idle" shape="dash">Off, GEMINI_API_KEY is not set</Status>],
              ["Model", agent.data.model],
              ["Prompt", agent.data.promptVersion],
            ]}
          />
        ) : <ErrorNotice error={agent.error} />}
      </Section>
      <Members />
    </>
  );
}

function ApiKey() {
  const project = useProject();
  const { reload } = useSession();
  const [key, setKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  return (
    <Section title="API key">
      <p className="lede">Workers use this key to join the project. Only a hash is stored, so a key can be shown just once, when it is made.</p>
      {key ? (
        <div className="notice">
          <p>Copy the new key now. It will not be shown again. Set it as <code>PROJECT_API_KEY</code> and restart your workers.</p>
          <p className="secret"><code>{key}</code></p>
          <button className="button" onClick={() => void navigator.clipboard.writeText(key).then(() => setCopied(true))}>{copied ? "Copied" : "Copy"}</button>
        </div>
      ) : (
        <Facts items={[["Current key", <span key="k" className="mono">{project.apiKeyPrefix}…</span>]]} />
      )}
      {project.canAdmin && !key && (
        <ConfirmButton
          label="Make a new key"
          title="Make a new API key?"
          onConfirm={async () => {
            const { apiKey } = await api<{ apiKey: string }>("POST", `/api/projects/${project.id}/api-key`);
            setKey(apiKey);
            await reload();
          }}
        >
          <p>The current key stops working at once. Workers that are running keep going, but they cannot register again until they have the new key.</p>
        </ConfirmButton>
      )}
    </Section>
  );
}

function Members() {
  const { orgId, canAdmin } = useProject();
  const members = useApi<OrgMember[]>(`/api/orgs/${orgId}/members`);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ email: "", role: "member" });
  return (
    <Section title="Members" aside={canAdmin && <button className="text-button" onClick={() => setAdding(true)}>Add a member</button>}>
      {members.data ? (
        <Table<Jsonify<OrgMember>>
          caption="Members"
          rows={members.data}
          rowKey={(m) => m.user.id}
          columns={[
            { label: "Name", render: (m) => m.user.name },
            { label: "Email", render: (m) => m.user.email },
            { label: "Role", render: (m) => m.role },
            { label: "Joined", align: "end", render: (m) => dateTime(m.joinedAt) },
          ]}
        />
      ) : members.error ? <ErrorNotice error={members.error} onRetry={members.reload} /> : <Loading what="members" />}
      {adding && (
        <Dialog
          title="Add a member"
          submitLabel="Add"
          onClose={() => setAdding(false)}
          onSubmit={async () => { await api("POST", `/api/orgs/${orgId}/members`, form); members.reload(); }}
        >
          <Field label="Email" hint="The person needs an account already."><input type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
          <Field label="Role">
            <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
              <option value="viewer">Viewer: can look</option>
              <option value="member">Member: can run and retry jobs</option>
              <option value="admin">Admin: can also change queues, keys and members</option>
            </select>
          </Field>
        </Dialog>
      )}
    </Section>
  );
}
