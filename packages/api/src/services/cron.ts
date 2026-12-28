import { CronExpressionParser } from "cron-parser";
import { badRequest } from "../errors";

/** The next time a schedule is due after `from`, in the schedule's own timezone. */
export function nextCronRun(expression: string, timezone: string, from: Date = new Date()): Date {
  return CronExpressionParser.parse(expression, { tz: timezone, currentDate: from }).next().toDate();
}

/** Same, for user input: explains what is wrong instead of throwing a parser error. */
export function parseSchedule(expression: string, timezone: string): Date {
  try {
    new Intl.DateTimeFormat("en", { timeZone: timezone });
  } catch {
    throw badRequest(`Unknown timezone "${timezone}". Use a name such as Europe/London.`);
  }
  if (expression.trim().split(/\s+/).length !== 5) {
    throw badRequest("A cron expression needs five fields: minute, hour, day of month, month, day of week");
  }
  try {
    return nextCronRun(expression, timezone);
  } catch (err) {
    throw badRequest(`Invalid cron expression "${expression}": ${(err as Error).message}`);
  }
}
