import {
  ApiError,
  FunctionCallingConfigMode,
  GoogleGenAI,
  ThinkingLevel,
  type Content,
  type GenerateContentResponse,
} from "@google/genai";
import { ModelError, type ChatModel, type Message, type ModelRequest, type ModelTurn } from "./model";

/**
 * Gemini through Google's Gen AI SDK, with manual function calling.
 *
 * - Function calling mode ANY makes every turn a tool call. The agent finishes
 *   by calling `submit_diagnosis`, so there is no free text to parse.
 * - `temperature` is not set, because Gemini 3 models deprecate it.
 * - The SDK retries five times by default. That is switched off, so the loop's
 *   own time limit and backoff stay in control.
 */
export class GeminiModel implements ChatModel {
  private readonly client: GoogleGenAI;

  constructor(
    apiKey: string,
    readonly name: string
  ) {
    this.client = new GoogleGenAI({ apiKey, httpOptions: { retryOptions: { attempts: 1 } } });
  }

  async generate(request: ModelRequest): Promise<ModelTurn> {
    let response: GenerateContentResponse;
    try {
      response = await this.client.models.generateContent({
        model: this.name,
        contents: request.messages.map(toContent),
        config: {
          systemInstruction: request.system || undefined,
          abortSignal: request.signal,
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          tools: [
            {
              functionDeclarations: request.tools.map((t) => ({
                name: t.name,
                description: t.description,
                parametersJsonSchema: t.parameters,
              })),
            },
          ],
          toolConfig: {
            functionCallingConfig: {
              mode: FunctionCallingConfigMode.ANY,
              allowedFunctionNames: request.allowedTools,
            },
          },
        },
      });
    } catch (err) {
      if (request.signal.aborted) throw request.signal.reason;
      throw toModelError(err);
    }

    const usage = response.usageMetadata;
    return {
      text: response.candidates?.[0]?.content?.parts?.map((p) => (p.thought ? "" : (p.text ?? ""))).join("") ?? "",
      toolCalls: (response.functionCalls ?? []).map((c) => ({ id: c.id, name: c.name ?? "", args: c.args ?? {} })),
      usage: {
        inputTokens: usage?.promptTokenCount ?? 0,
        outputTokens: (usage?.candidatesTokenCount ?? 0) + (usage?.thoughtsTokenCount ?? 0),
      },
      raw: response.candidates?.[0]?.content ?? null,
    };
  }
}

function toContent(message: Message): Content {
  switch (message.role) {
    case "user":
      return { role: "user", parts: [{ text: message.text }] };
    case "model":
      return (message.turn.raw as Content | null) ?? { role: "model", parts: [{ text: message.turn.text || "(empty)" }] };
    case "tool":
      return {
        role: "user",
        parts: message.results.map((r) => ({ functionResponse: { id: r.id, name: r.name, response: r.response } })),
      };
  }
}

/** Turns SDK and network errors into messages that are safe to show. */
export function toModelError(err: unknown): ModelError {
  if (!(err instanceof ApiError)) {
    return new ModelError("model_unavailable", "Could not reach the Gemini API", true);
  }
  const { status, message } = err;
  if (status === 429) {
    const seconds = /"retryDelay":\s*"(\d+(?:\.\d+)?)s"/.exec(message)?.[1];
    return new ModelError(
      "rate_limited",
      "The Gemini API rate limit or quota was reached",
      true,
      seconds ? Number(seconds) * 1000 : undefined
    );
  }
  if (status === 401 || status === 403 || (status === 400 && /api key/i.test(message))) {
    return new ModelError("model_auth", "The Gemini API rejected GEMINI_API_KEY", false);
  }
  if (status === 404) {
    return new ModelError("model_rejected", "The Gemini API does not know this model. Check GEMINI_MODEL.", false);
  }
  if (status === 408 || status >= 500) {
    return new ModelError("model_unavailable", `The Gemini API is unavailable (HTTP ${status})`, true);
  }
  return new ModelError("model_rejected", `The Gemini API rejected the request (HTTP ${status})`, false);
}
