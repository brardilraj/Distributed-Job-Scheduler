import { desc, eq } from "drizzle-orm";
import type { FailureCategory, RuleBasedDiagnosis } from "@job-scheduler/shared";
import { jobExecutions, type Db } from "@job-scheduler/shared/db";
import type { Failure } from "./failure";
import { Redactor } from "./redact";

interface Rule {
  name: string;
  pattern: RegExp;
  category: FailureCategory;
  isTransient: boolean;
  cause: string;
  actions: string[];
}

/** First match wins, so the more specific patterns come first. */
const RULES: Rule[] = [
  {
    name: "no handler",
    pattern: /no handler (?:registered|found)/i,
    category: "missing_handler",
    isTransient: false,
    cause: "No worker has code for this job name.",
    actions: ["Check the job name for typing errors", "Deploy a worker that supports this job type"],
  },
  {
    name: "invalid payload",
    pattern: /invalid payload|HTTP (?:400|404|422)\b/i,
    category: "invalid_payload",
    isTransient: false,
    cause: "The job's own data was rejected.",
    actions: ["Correct the payload where the job is created, then add a new job"],
  },
  {
    name: "worker lost",
    pattern: /worker (?:lost|shut down|crashed)/i,
    category: "worker_crash",
    isTransient: true,
    cause: "The worker stopped while the job was running.",
    actions: ["Check the worker's memory use and its last log lines", "Check whether the first run had side effects, then retry"],
  },
  {
    name: "DNS error",
    pattern: /ENOTFOUND|EAI_AGAIN|getaddrinfo|resolving the host name/i,
    category: "dns",
    isTransient: false,
    cause: "The host name could not be resolved.",
    actions: ["Check the host name in the payload", "Check DNS from the worker's network"],
  },
  {
    name: "HTTP 401 or 403",
    pattern: /HTTP (?:401|403)\b/i,
    category: "auth",
    isTransient: false,
    cause: "The remote service rejected the credentials.",
    actions: ["Renew the credentials used by this job", "Check their permissions"],
  },
  {
    name: "HTTP 5xx or 429",
    pattern: /HTTP (?:5\d\d|429)\b/i,
    category: "remote_server_error",
    isTransient: true,
    cause: "The remote service answered with an error of its own.",
    actions: ["Check the status of the remote service", "Retry once it has recovered"],
  },
  {
    name: "timeout",
    pattern: /timed? ?out|ETIMEDOUT/i,
    category: "timeout",
    isTransient: true,
    cause: "The remote service did not answer in time.",
    actions: ["Check the response time of the remote service", "Raise timeoutMs if slow answers are normal"],
  },
  {
    name: "connection error",
    pattern: /ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH|EPIPE|socket hang up/i,
    category: "connection",
    isTransient: true,
    cause: "No connection to the remote service could be made or kept.",
    actions: ["Check that the service is running and listening on this host and port", "Check firewall rules"],
  },
];

const NO_MATCH: Omit<Rule, "pattern"> = {
  name: "no rule matched",
  category: "unknown",
  isTransient: false,
  cause: "The final error does not match any known pattern.",
  actions: ["Read the log of the last attempt"],
};

/**
 * A lookup on the final error message, for when no model is available. It is not
 * AI, it reads nothing but that one message, and callers must label it as
 * rule-based. The result is never stored.
 */
export async function ruleBasedDiagnosis(db: Db, failure: Failure): Promise<RuleBasedDiagnosis> {
  const error = failure.dlq.finalError ?? "";
  const rule = RULES.find((r) => r.pattern.test(error)) ?? NO_MATCH;
  const [last] = await db
    .select({ id: jobExecutions.id })
    .from(jobExecutions)
    .where(eq(jobExecutions.jobId, failure.job.id))
    .orderBy(desc(jobExecutions.startedAt))
    .limit(1);
  const detail = `Final error: ${new Redactor(failure.job.payload).text(error || "(none recorded)")}`.slice(0, 300);
  const source = last ? ({ type: "execution", id: last.id } as const) : ({ type: "job", id: failure.job.id } as const);
  return {
    source: "rule_based",
    matchedRule: rule.name,
    output: {
      rootCause: rule.cause,
      category: rule.category,
      isTransient: rule.isTransient,
      evidence: [{ ...source, ref: `${source.type}:${source.id.slice(0, 8)}`, detail, jobId: failure.job.id }],
      recommendedActions: rule.actions,
      safeToRetry: false, // a pattern cannot tell whether repeating the work is harmless
    },
  };
}
