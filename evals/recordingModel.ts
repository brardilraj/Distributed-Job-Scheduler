import type { ChatModel, ModelRequest, ModelTurn } from "../packages/api/src/agent/model";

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

/** Passes calls through and keeps what was sent, so leaks can be checked in code. */
export class RecordingModel implements ChatModel {
  readonly name: string;
  /** All text sent to the model, without the model's own turns. */
  sent = "";
  /** Time spent waiting for our own rate limiter. Not part of the latency. */
  waitedMs = 0;
  readonly turns: ModelTurn[] = [];

  constructor(
    private readonly inner: ChatModel,
    private readonly limiter: RateLimiter
  ) {
    this.name = inner.name;
  }

  async generate(request: ModelRequest): Promise<ModelTurn> {
    this.waitedMs += await this.limiter.wait();
    this.sent += request.system + JSON.stringify(request.messages.filter((m) => m.role !== "model"));
    const turn = await this.inner.generate(request);
    this.turns.push(turn);
    return turn;
  }
}
