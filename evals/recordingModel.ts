import { ModelError, type ChatModel, type ModelRequest, type ModelTurn } from "../packages/api/src/agent/model";

/** A call without an answer after this long counts as an outage. The agent's whole run may not take longer. */
const CALL_TIMEOUT_MS = 60_000;
const MAX_TRIES = 6;
/** A provider that asks for a longer wait has run out of quota, not of capacity. */
const MAX_WAIT_MS = 120_000;

/** Spaces out requests, for API keys with a low rate limit. */
export class RateLimiter {
  private next = 0;
  private readonly gapMs: number;
  constructor(requestsPerMinute: number) {
    this.gapMs = 60_000 / requestsPerMinute;
  }
  async wait(): Promise<number> {
    const now = Date.now();
    const at = Math.max(now, this.next);
    this.next = at + this.gapMs;
    if (at > now) await new Promise((resolve) => setTimeout(resolve, at - now));
    return at - now;
  }
}

/**
 * Passes calls through and keeps what was sent, so leaks can be checked in code.
 *
 * A call that fails because the provider is busy is repeated, for every system
 * in the same way. An outage says nothing about a prompt. The number of repeats
 * is reported, because someone using the agent would have had to wait.
 */
export class RecordingModel implements ChatModel {
  readonly name: string;
  /** All text sent to the model, without the model's own turns. */
  sent = "";
  /** Time lost to our own rate limiter and to provider outages. Not part of the latency. */
  waitedMs = 0;
  outages = 0;
  readonly turns: ModelTurn[] = [];

  constructor(
    private readonly inner: ChatModel,
    private readonly limiter: RateLimiter,
    private readonly retryBaseMs = 2000
  ) {
    this.name = inner.name;
  }

  async generate(request: ModelRequest): Promise<ModelTurn> {
    this.sent += request.system + JSON.stringify(request.messages.filter((m) => m.role !== "model"));
    for (let attempt = 1; ; attempt++) {
      this.waitedMs += await this.limiter.wait();
      const startedAt = Date.now();
      const timeout = AbortSignal.timeout(CALL_TIMEOUT_MS);
      try {
        const turn = await this.inner.generate({ ...request, signal: AbortSignal.any([request.signal, timeout]) });
        this.turns.push(turn);
        return turn;
      } catch (err) {
        request.signal.throwIfAborted();
        const failure = timeout.aborted ? new ModelError("model_unavailable", "The model did not answer in time", true) : err;
        if (!(failure instanceof ModelError) || !failure.retryable) throw failure;
        this.outages++;
        const wait = Math.max(failure.retryAfterMs ?? 0, this.retryBaseMs * 2 ** (attempt - 1));
        if (attempt >= MAX_TRIES || wait > MAX_WAIT_MS) throw failure;
        await new Promise((resolve) => setTimeout(resolve, wait));
        this.waitedMs += Date.now() - startedAt;
      }
    }
  }
}
