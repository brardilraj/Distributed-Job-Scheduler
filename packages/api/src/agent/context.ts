/** Helpers that turn raw records into short, relevant context for the model. */
import { errorSignature, type LogLevel } from "@job-scheduler/shared";

/** Upper bound for one tool result, in characters (about 2,000 tokens). */
export const MAX_RESULT_CHARS = 8000;
const MAX_STRING_CHARS = 600;
const MAX_STACK_FRAMES = 5;

export function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}… [${text.length - max} more characters]`;
}

/**
 * Keeps the frames that point at project code. Frames from Node itself and from
 * dependencies cost tokens and rarely explain why a job failed.
 */
export function trimStack(stack: string | null): string[] | undefined {
  if (!stack) return undefined;
  const frames = stack
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("at "));
  const own = frames.filter((f) => !/node_modules|\bnode:|<anonymous>/.test(f));
  const kept = (own.length > 0 ? own : frames).slice(0, MAX_STACK_FRAMES).map(
    // Absolute paths hold user names and say nothing about the failure.
    (f) => f.replace(/(?:file:\/\/)?\/?(?:[A-Za-z]:)?[^\s()]*[\\/](packages[\\/][^\s()]+)/, "$1").replace(/\\/g, "/")
  );
  return kept.length > 0 ? kept : undefined;
}

export interface LogLine {
  id: string;
  level: LogLevel;
  message: string;
  metadata: unknown;
  loggedAt: Date | null;
}

/** Folds runs of the same message into one line with a count. */
export function collapseLogs<T extends LogLine>(lines: T[]): (T & { repeated: number })[] {
  const result: (T & { repeated: number })[] = [];
  let previous = "";
  for (const line of lines) {
    const signature = `${line.level}:${errorSignature(line.message)}`;
    const last = result[result.length - 1];
    if (last && signature === previous) last.repeated += 1;
    else result.push({ ...line, repeated: 1 });
    previous = signature;
  }
  return result;
}

/** Times relative to the failure are shorter than timestamps and easier to compare. */
export function relativeTime(at: Date | string | null, reference: Date): string | undefined {
  if (!at) return undefined;
  const seconds = (new Date(at).getTime() - reference.getTime()) / 1000;
  const sign = seconds < 0 ? "-" : "+";
  const abs = Math.abs(seconds);
  if (abs < 120) return `${sign}${abs.toFixed(1)}s`;
  if (abs < 7200) return `${sign}${Math.round(abs / 60)}m`;
  if (abs < 172_800) return `${sign}${Math.round(abs / 3600)}h`;
  return `${sign}${Math.round(abs / 86_400)}d`;
}

/**
 * Fits a tool result into the size limit. Long strings are cut first. If that
 * is not enough, items are dropped from the middle of the longest list, because
 * the first and the last entries usually tell the story.
 */
export function capResult(result: Record<string, unknown>, maxChars = MAX_RESULT_CHARS): Record<string, unknown> {
  const out = cutStrings(result) as Record<string, unknown>;
  while (JSON.stringify(out).length > maxChars) {
    const lists = Object.entries(out).filter((e): e is [string, unknown[]] => Array.isArray(e[1]) && e[1].length > 2);
    const longest = lists.sort((a, b) => JSON.stringify(b[1]).length - JSON.stringify(a[1]).length)[0];
    if (!longest) return { truncated: true, text: JSON.stringify(out).slice(0, maxChars) };
    const [key, items] = longest;
    out[key] = items.filter((_, i) => i !== Math.floor(items.length / 2));
    out[`${key}Omitted`] = Number(out[`${key}Omitted`] ?? 0) + 1;
  }
  return out;
}

function cutStrings(value: unknown): unknown {
  if (typeof value === "string") return truncate(value, MAX_STRING_CHARS);
  if (Array.isArray(value)) return value.map(cutStrings);
  if (value !== null && typeof value === "object" && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.entries(value).flatMap(([k, v]) => (v === undefined || v === null ? [] : [[k, cutStrings(v)]]))
    );
  }
  return value;
}
