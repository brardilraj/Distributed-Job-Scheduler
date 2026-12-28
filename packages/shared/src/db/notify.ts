import { sql } from "drizzle-orm";
import type { DbOrTx } from "./client";
import { EVENT_CHANNEL, type JobFlowEvent } from "../events";

/**
 * Publishes a live update through Postgres. Call it inside the transaction that
 * makes the change: Postgres delivers the message only if that transaction
 * commits, so the dashboard never hears about something that did not happen.
 */
export async function notify(db: DbOrTx, event: JobFlowEvent): Promise<void> {
  await db.execute(sql`SELECT pg_notify(${EVENT_CHANNEL}, ${JSON.stringify(event)})`);
}
