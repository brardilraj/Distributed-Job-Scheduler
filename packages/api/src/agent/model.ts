/**
 * The small interface between the agent loop and a model provider. The loop
 * only knows these types, so tests can script a model and a different provider
 * needs one new file.
 */
export interface ToolDeclaration {
  name: string;
  description: string;
  /** JSON Schema of the arguments. */
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  /** Set by the provider. It has to be sent back with the result. */
  id?: string;
  name: string;
  args: Record<string, unknown>;
}

export interface ToolResult {
  id?: string;
  name: string;
  response: Record<string, unknown>;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface ModelTurn {
  text: string;
  toolCalls: ToolCall[];
  usage: TokenUsage;
  /**
   * The provider's own message, passed back unchanged on the next request.
   * Gemini puts thought signatures in it and rejects a history without them.
   */
  raw: unknown;
}

export type Message =
  | { role: "user"; text: string }
  | { role: "model"; turn: ModelTurn }
  | { role: "tool"; results: ToolResult[] };

export interface ModelRequest {
  system: string;
  messages: Message[];
  tools: ToolDeclaration[];
  /** The model has to call one of these. */
  allowedTools: string[];
  signal: AbortSignal;
}

export interface ChatModel {
  readonly name: string;
  generate(request: ModelRequest): Promise<ModelTurn>;
}

export type ModelErrorCode = "rate_limited" | "model_unavailable" | "model_auth" | "model_rejected";

export class ModelError extends Error {
  constructor(
    readonly code: ModelErrorCode,
    message: string,
    readonly retryable: boolean,
    /** How long the provider asked us to wait. */
    readonly retryAfterMs?: number
  ) {
    super(message);
    this.name = "ModelError";
  }
}
