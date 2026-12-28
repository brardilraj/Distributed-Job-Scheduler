import { z } from "zod/v4";
import { FAILURE_CATEGORIES, type Diagnosis, type ResolvedEvidence } from "@job-scheduler/shared";
import type { EvidenceLedger } from "./evidence";
import type { ToolDeclaration } from "./model";

export const diagnosisSchema = z.strictObject({
  rootCause: z.string().min(10).max(1000).describe("What went wrong and why, in one to three sentences."),
  category: z.enum(FAILURE_CATEGORIES).describe("The root cause, not the last symptom."),
  isTransient: z.boolean().describe("True if the same job, unchanged, would probably succeed later."),
  confidence: z.number().min(0).max(1).describe("How well the evidence supports the root cause."),
  evidence: z
    .array(
      z.strictObject({
        ref: z.string().describe("A reference copied from a tool result, such as log_1a2b3c4d."),
        detail: z.string().min(1).max(300).describe("What this record shows."),
      })
    )
    .max(8),
  recommendedActions: z.array(z.string().min(3).max(300)).min(1).max(5).describe("Most useful action first."),
  safeToRetry: z.boolean().describe("True if retrying now is likely to help and unlikely to cause harm."),
});

/** Keywords the Gemini API does not list as supported are left out. */
export function toJsonSchema(schema: z.ZodType): Record<string, unknown> {
  return z.toJSONSchema(schema, {
    override: ({ jsonSchema }) => {
      for (const key of ["$schema", "default", "pattern", "minLength", "maxLength"] as const) delete jsonSchema[key];
    },
  }) as Record<string, unknown>;
}

export const SUBMIT_TOOL = "submit_diagnosis";
export const submitDeclaration: ToolDeclaration = {
  name: SUBMIT_TOOL,
  description: "Finish the investigation and hand in the diagnosis. Call this once, when the evidence is clear or used up.",
  parameters: toJsonSchema(diagnosisSchema),
};

export type ValidationResult =
  | { ok: true; diagnosis: Diagnosis<ResolvedEvidence> }
  | { ok: false; problems: string[] };

/** Checks the shape, and then that every piece of evidence is a record the agent saw. */
export function validateDiagnosis(args: unknown, ledger: EvidenceLedger): ValidationResult {
  const parsed = diagnosisSchema.safeParse(args);
  if (!parsed.success) {
    return { ok: false, problems: parsed.error.issues.map((i) => `${i.path.join(".") || "diagnosis"}: ${i.message}`) };
  }
  const { resolved, unknown } = ledger.resolve(parsed.data.evidence);
  const problems = unknown.map((ref) => `evidence: "${ref}" is not a record from any tool result you received`);
  if (parsed.data.evidence.length === 0 && parsed.data.category !== "unknown") {
    problems.push(`evidence: at least one record is needed for the category "${parsed.data.category}"`);
  }
  return problems.length > 0 ? { ok: false, problems } : { ok: true, diagnosis: { ...parsed.data, evidence: resolved } };
}
