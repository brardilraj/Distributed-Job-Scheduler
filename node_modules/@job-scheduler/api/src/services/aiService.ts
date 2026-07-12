// @ts-nocheck
import pino from "pino";

const log = pino({ name: "ai-service" });

interface FailureSummaryInput {
  jobName: string;
  payload: object;
  error: string;
  stack: string;
  attemptCount: number;
}

class AIService {
  private apiKey: string | undefined;

  constructor() {
    this.apiKey = process.env.GEMINI_API_KEY;
  }

  async generateFailureSummary(input: FailureSummaryInput): Promise<string> {
    if (!this.apiKey) {
      return this.generateMockSummary(input);
    }

    try {
      const prompt = `You are a senior backend engineer analyzing a failed background job.

Job Name: ${input.jobName}
Attempts Made: ${input.attemptCount}
Error: ${input.error}

Stack Trace:
${input.stack.slice(0, 2000)}

Payload (truncated):
${JSON.stringify(input.payload).slice(0, 500)}

Please provide a concise technical analysis (3-5 sentences) covering:
1. Root cause of the failure
2. Whether this looks like a transient or permanent error
3. Recommended remediation steps

Be specific and actionable. No generic advice.`;

      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=${this.apiKey}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { temperature: 0.2, maxOutputTokens: 512 },
          }),
        }
      );

      if (!response.ok) {
        log.warn({ status: response.status }, "Gemini API error, falling back to mock");
        return this.generateMockSummary(input);
      }

      const data = (await response.json()) as any;
      return data.candidates?.[0]?.content?.parts?.[0]?.text ?? this.generateMockSummary(input);
    } catch (err) {
      log.error({ err }, "AI summary generation failed");
      return this.generateMockSummary(input);
    }
  }

  private generateMockSummary(input: FailureSummaryInput): string {
    const isTimeout = input.error.toLowerCase().includes("timeout");
    const isConnection = input.error.toLowerCase().includes("connection") || input.error.toLowerCase().includes("econnrefused");
    const isMemory = input.error.toLowerCase().includes("memory") || input.error.toLowerCase().includes("heap");

    if (isTimeout) {
      return `**Transient Failure — Timeout**: The job "${input.jobName}" timed out after ${input.attemptCount} attempt(s). This is likely a transient issue caused by slow downstream services or resource contention. **Recommended action**: Increase the job timeout threshold, add circuit breaker logic, or optimize the upstream dependency. Consider adding p95 latency monitoring to the dependent service.`;
    }
    if (isConnection) {
      return `**Infrastructure Failure — Connection Refused**: The job "${input.jobName}" failed due to a network connectivity issue after ${input.attemptCount} attempt(s). The target service appears to be unreachable. **Recommended action**: Verify the target service health, check firewall rules and DNS resolution, and ensure retry logic includes connection-specific error handling with exponential backoff.`;
    }
    if (isMemory) {
      return `**Resource Exhaustion — Memory Error**: The job "${input.jobName}" ran out of memory after ${input.attemptCount} attempt(s). This may indicate a memory leak or processing of an unexpectedly large payload. **Recommended action**: Implement pagination or streaming for large data sets, increase worker memory limits, and add payload size validation before processing.`;
    }
    return `**Permanent Failure — Application Error**: The job "${input.jobName}" failed ${input.attemptCount} time(s) with error: "${input.error}". This appears to be a deterministic failure that will not resolve with retries. **Recommended action**: Review the job payload for validity, check dependent service contracts, and add input validation to prevent similar failures. The job has been moved to the Dead Letter Queue for manual inspection.`;
  }
}

export const aiService = new AIService();
