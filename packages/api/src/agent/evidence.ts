import type { DiagnosisEvidence, ResolvedEvidence } from "@job-scheduler/shared";

type RecordType = ResolvedEvidence["type"];
interface FetchedRecord {
  type: RecordType;
  id: string;
  jobId: string;
}

const PREFIX: Record<RecordType, string> = { log: "log", execution: "exec", job: "job" };

/**
 * Remembers which records the agent has really seen. Tools give each record a
 * short reference made from its database ID. Only references that were part of a
 * result sent to the model count, so the agent cannot cite a record that was cut
 * from a long result, and a made-up reference matches nothing.
 */
export class EvidenceLedger {
  private readonly known = new Map<string, FetchedRecord>();
  private readonly seen = new Set<string>();

  ref(type: RecordType, id: string, jobId: string): string {
    const hex = id.replace(/-/g, "");
    for (let length = 8; length <= hex.length; length += 4) {
      const ref = `${PREFIX[type]}_${hex.slice(0, length)}`;
      const existing = this.known.get(ref);
      if (!existing) this.known.set(ref, { type, id, jobId });
      if (!existing || existing.id === id) return ref;
    }
    throw new Error(`Could not create a reference for ${type} ${id}`);
  }

  /** Call with the exact text that is sent to the model. */
  markSeen(text: string): void {
    for (const ref of text.match(/\b(?:log|exec|job)_[0-9a-f]{8,32}\b/g) ?? []) {
      if (this.known.has(ref)) this.seen.add(ref);
    }
  }

  /** The record behind a reference, if the agent has seen it. */
  lookup(ref: string): FetchedRecord | null {
    return this.seen.has(ref) ? this.known.get(ref)! : null;
  }

  resolve(evidence: DiagnosisEvidence[]): { resolved: ResolvedEvidence[]; unknown: string[] } {
    const resolved: ResolvedEvidence[] = [];
    const unknown: string[] = [];
    for (const item of evidence) {
      const record = this.lookup(item.ref);
      if (record) resolved.push({ ...item, ...record });
      else unknown.push(item.ref);
    }
    return { resolved, unknown };
  }
}
