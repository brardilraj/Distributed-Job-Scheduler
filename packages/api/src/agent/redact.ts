/**
 * Removes secrets before anything reaches the model, and again before the
 * model's answer is stored. Two layers:
 *
 * 1. Patterns that find secrets by their field name or their shape.
 * 2. Exact values. A secret found in the job payload is also removed wherever
 *    it appears later, such as in a log line that prints it without a label.
 */
export const REDACTED = "[REDACTED]";

const SENSITIVE_NAME =
  "(?:password|passwd|pwd|passphrase|secret|token|api[-_ ]?key|access[-_]?key|private[-_]?key|credentials?|authorization|cookie|session[-_]?id|signature)";
const SENSITIVE_FIELD = new RegExp(`${SENSITIVE_NAME}|^auth$`, "i");

const PATTERNS: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, REDACTED],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, `$1 ${REDACTED}`],
  [/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]*)?/g, REDACTED],
  // Known key formats: Stripe and OpenAI, GitHub, GitLab, Slack, AWS, Google, JobFlow
  [/\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{10,}/g, REDACTED],
  [/\b(?:gh[pousr]_|github_pat_|glpat-|xox[abprs]-)[A-Za-z0-9_-]{10,}/g, REDACTED],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, REDACTED],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, REDACTED],
  [/\bjf_[0-9a-f]{16,}/g, REDACTED],
  // user:password@ in a URL
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@"'<>]+@/gi, `$1${REDACTED}@`],
  // name=value and name: value, unless the value only describes the field, as in
  // "token: Required" from a validation error
  [
    new RegExp(
      `(["']?[\\w-]*${SENSITIVE_NAME}[\\w-]*["']?\\s*[:=]\\s*)` +
        `(?!\\[REDACTED\\]|["']?(?:required|missing|expired|invalid|expected|must|undefined|null|true|false|not)\\b)` +
        `("[^"]*"|'[^']*'|[^\\s,;&}\\]]+)`,
      "gi"
    ),
    `$1${REDACTED}`,
  ],
  // Long mixed-case strings with digits are almost always random tokens
  [/\b(?=[A-Za-z0-9_-]*[a-z])(?=[A-Za-z0-9_-]*[A-Z])(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{32,}\b/g, REDACTED],
];

export class Redactor {
  private readonly values: string[];

  /** `source` is the raw payload. Its secrets are remembered as exact values. */
  constructor(source: unknown = undefined) {
    const found = new Set<string>();
    collectSecrets(source, false, found);
    // Longest first, so that a secret containing another one is fully removed.
    this.values = [...found].sort((a, b) => b.length - a.length);
  }

  text(input: string): string {
    let out = input;
    for (const value of this.values) out = out.split(value).join(REDACTED);
    for (const [pattern, replacement] of PATTERNS) out = out.replace(pattern, replacement);
    return out;
  }

  /** Redacts every string in a value, and the whole value of sensitive fields. */
  deep<T>(input: T): T {
    return this.visit(input) as T;
  }

  private visit(input: unknown): unknown {
    if (typeof input === "string") return this.text(input);
    if (Array.isArray(input)) return input.map((v) => this.visit(v));
    if (input instanceof Date) return input;
    if (input !== null && typeof input === "object") {
      return Object.fromEntries(
        Object.entries(input).map(([key, value]) => [
          key,
          SENSITIVE_FIELD.test(key) && value !== null && typeof value !== "boolean" ? REDACTED : this.visit(value),
        ])
      );
    }
    return input;
  }
}

/** Shorter values, such as "admin", would remove ordinary words from the logs. */
const MIN_SECRET_LENGTH = 6;

function collectSecrets(input: unknown, sensitive: boolean, found: Set<string>): void {
  if (typeof input === "string") {
    if (sensitive) {
      addSecret(input, found);
      const scheme = /^(?:Bearer|Basic|Token)\s+(.+)$/i.exec(input);
      if (scheme) addSecret(scheme[1]!, found);
    }
    collectFromUrl(input, found);
  } else if (Array.isArray(input)) {
    for (const value of input) collectSecrets(value, sensitive, found);
  } else if (input !== null && typeof input === "object") {
    for (const [key, value] of Object.entries(input)) {
      collectSecrets(value, sensitive || SENSITIVE_FIELD.test(key), found);
    }
  }
}

function collectFromUrl(text: string, found: Set<string>): void {
  if (!text.includes("://")) return;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return;
  }
  if (url.password) {
    addSecret(url.password, found);
    try {
      addSecret(decodeURIComponent(url.password), found);
    } catch {
      // Not valid percent-encoding: the raw form above is enough.
    }
  }
  for (const [name, value] of url.searchParams) if (SENSITIVE_FIELD.test(name)) addSecret(value, found);
}

function addSecret(value: string, found: Set<string>): void {
  const secret = value.trim();
  if (secret.length < MIN_SECRET_LENGTH) return;
  found.add(secret);
  found.add(encodeURIComponent(secret));
  found.add(Buffer.from(secret, "utf8").toString("base64"));
}
