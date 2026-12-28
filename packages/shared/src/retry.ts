export type RetryStrategy = "fixed" | "linear" | "exponential";

export interface RetryPolicy {
  strategy: RetryStrategy;
  initialDelayMs: number;
  maxDelayMs: number;
  multiplier: number;
  jitter: boolean;
}

/** Used by queues that have no retry policy of their own. */
export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  strategy: "exponential",
  initialDelayMs: 1000,
  maxDelayMs: 60000,
  multiplier: 2,
  jitter: true,
};

/**
 * Delay before the next attempt. `attempt` is the attempt that just failed,
 * counted from 1. Jitter picks a value between 50% and 100% of the delay, so
 * jobs that failed together do not all come back together.
 */
export function calculateDelay(policy: RetryPolicy, attempt: number, random: () => number = Math.random): number {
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
  }
  delay = Math.min(delay, policy.maxDelayMs);
  if (policy.jitter) delay *= 0.5 + random() * 0.5;
  return Math.max(Math.round(delay), 100);
}
