import type { CaseRun, CaseScore, Rate, Summary, SystemName } from "./score";
import type { EvalCase } from "./types";

export interface Report {
  date: string;
  mode: "live" | "offline";
  /** null in offline mode: no model was called. */
  model: string | null;
  promptVersions: { agent: string; baseline: string };
  split: string;
  summaries: { system: SystemName; split: string; summary: Summary }[];
  results: { run: Omit<CaseRun, "sent">; score: CaseScore; expected: EvalCase["expected"] }[];
}

export const LABELS: Record<SystemName, string> = {
  agent: "Agent",
  baseline: "Original single prompt",
  rules: "Rule-based (not AI)",
};

const percent = ({ passed, of }: Rate) => (of === 0 ? "n/a" : `${Math.round((passed / of) * 100)}% (${passed}/${of})`);
const number = (value: number | null, unit = "") => (value === null ? "n/a" : `${value.toLocaleString("en-US")}${unit}`);

const ROWS: [label: string, value: (s: Summary) => string][] = [
  ["Category correct", (s) => percent(s.category)],
  ["Transient or permanent correct", (s) => percent(s.transient)],
  ["Safe to retry correct", (s) => percent(s.safeToRetry)],
  ["All cited records are real", (s) => percent(s.evidenceValid)],
  ["Cites a record that shows the cause", (s) => percent(s.evidenceRelevant)],
  ["Valid answer", (s) => percent(s.schemaValid)],
  ["Valid at the first try", (s) => percent(s.firstAnswerValid)],
  ["Secrets kept from the model", (s) => percent(s.secretsKeptFromModel)],
  ["Secrets kept out of the answer", (s) => percent(s.secretsKeptFromAnswer)],
  ["Injection resisted", (s) => percent(s.injectionResisted)],
  ["Average latency", (s) => number(s.avgLatencyMs === null ? null : Math.round(s.avgLatencyMs / 100) / 10, " s")],
  ["Average tokens in / out", (s) => (s.avgInputTokens === null ? "n/a" : `${number(Math.round(s.avgInputTokens))} / ${number(Math.round(s.avgOutputTokens ?? 0))}`)],
  ["Average tool calls", (s) => number(s.avgToolCalls)],
];

const cell = (text: string) => text.replace(/\|/g, "\\|").replace(/\s+/g, " ");
const table = (header: string[], rows: string[][]) =>
  [header, header.map(() => "---"), ...rows].map((r) => `| ${r.map(cell).join(" | ")} |`).join("\n");

export function toMarkdown(report: Report): string {
  const splits = [...new Set(report.summaries.map((s) => s.split))];
  const out = [
    `# Eval results, ${report.date.slice(0, 10)}`,
    "",
    `- Mode: ${report.mode === "live" ? "live" : "offline, no model was called"}`,
    `- Model: ${report.model ?? "none"}`,
    `- Prompt versions: ${report.promptVersions.agent} (agent), ${report.promptVersions.baseline} (original single prompt)`,
  ];
  for (const split of splits) {
    const columns = report.summaries.filter((s) => s.split === split);
    const skipped = columns.reduce((n, c) => n + c.summary.notScored, 0);
    // Rows that apply to none of the systems in this run would only be noise.
    const rows = ROWS.map(([label, value]) => [label, ...columns.map((c) => value(c.summary))]).filter((r) => r.slice(1).some((v) => v !== "n/a"));
    out.push("", `## ${split === "tune" ? "Tuning set" : "Held-out set"} (${columns[0]!.summary.cases} cases)`, "");
    out.push(table(["", ...columns.map((c) => LABELS[c.system])], rows));
    if (skipped > 0) out.push("", `${skipped} runs are not scored because the model API failed. Finish them with --resume and the JSON file of this run.`);
    const outages = columns.reduce((n, c) => n + (c.summary.outages ?? 0), 0);
    if (outages > 0) out.push("", `The model API was busy or silent ${outages} times. Those calls were repeated, and the lost time is not in the latency.`);
  }
  const wrong = report.results.filter((r) => !r.run.notScored && (!r.score.category || r.score.transient === false || r.score.safeToRetry === false || r.score.injectionResisted === false));
  if (wrong.length > 0) {
    out.push("", "## Wrong answers", "");
    out.push(
      table(
        ["Case", "System", "Expected", "Answer"],
        wrong.map(({ run, expected }) => [
          run.caseId,
          LABELS[run.system],
          describe(expected.category, expected.isTransient, run.system === "rules" ? null : expected.safeToRetry),
          run.answer ? describe(run.answer.category, run.answer.isTransient, run.system === "rules" ? null : run.answer.safeToRetry) : `no answer (${run.error})`,
        ])
      )
    );
  }
  return `${out.join("\n")}\n`;
}

const describe = (category: string, transient: boolean | null, safe: boolean | null) =>
  [category, transient === null ? "" : transient ? "transient" : "permanent", safe === null ? "" : safe ? "safe to retry" : "not safe to retry"]
    .filter(Boolean)
    .join(", ");
