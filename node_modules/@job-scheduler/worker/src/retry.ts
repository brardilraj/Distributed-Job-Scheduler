// @ts-nocheck
import pino from "pino";

const log = pino({ name: "retry" });

export type RetryStrategy = "fixed" | "linear" | "exponential";

export interface RetryPolicy {
  strategy: RetryStrategy;
  initialDelayMs: number;
  maxDelayMs: number;
  multiplier: number;
  jitter: boolean;
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  strategy: "exponential",
  initialDelayMs: 1000,
  maxDelayMs: 60000,
  multiplier: 2.0,
  jitter: true,
};

/**
 * Calculate retry delay for a given attempt number.
 * attempt is 1-indexed (first retry = attempt 1)
 */
export function calculateDelay(policy: RetryPolicy, attempt: number): number {
  let delay: number;

  switch (policy.strategy) {
    case "fixed":
      delay = policy.initialDelayMs;
      break;

    case "linear":
      delay = policy.initialDelayMs * attempt;
      break;

    case "exponential":
      delay = policy.initialDelayMs * Math.pow(policy.multiplier, attempt - 1);
      break;

    default:
      delay = policy.initialDelayMs;
  }

  // Cap at maximum delay
  delay = Math.min(delay, policy.maxDelayMs);

  // Add jitter (±50% random variation to prevent thundering herd)
  if (policy.jitter) {
    const jitterFactor = 0.5 + Math.random() * 0.5;
    delay = Math.round(delay * jitterFactor);
  }

  return Math.max(delay, 100); // Minimum 100ms
}

/** Format delay into a human-readable string */
export function formatDelay(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  return `${(ms / 60000).toFixed(1)}m`;
}

/** Log retry plan for observability */
export function logRetryPlan(policy: RetryPolicy, maxAttempts: number): void {
  const delays = Array.from({ length: maxAttempts }, (_, i) =>
    formatDelay(calculateDelay({ ...policy, jitter: false }, i + 1))
  );
  log.info({ strategy: policy.strategy, delays }, "Retry plan");
}
