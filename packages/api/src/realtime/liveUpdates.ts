import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import type { FastifyBaseLogger } from "fastify";
import type postgres from "postgres";
import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod/v4";
import { EVENT_CHANNEL, type JobFlowEvent } from "@job-scheduler/shared";
import type { Db } from "@job-scheduler/shared/db";
import { findAccess } from "../middleware/access";
import type { TokenUser } from "../middleware/auth";

const authMessage = z.object({ type: z.literal("auth"), token: z.string(), projectId: z.string() });

const AUTH_TIMEOUT_MS = 5000;
const CHECK_INTERVAL_MS = 30_000;
/** Close codes 4000 to 4999 are free for applications. */
export const CLOSE_UNAUTHORIZED = 4401;

interface Client {
  socket: WebSocket;
  alive: boolean;
  /** Set once the client has signed in. Until then it receives nothing. */
  session: { userId: string; projectId: string; expiresAt: number } | null;
}

interface LiveUpdateOptions {
  server: Server;
  client: postgres.Sql;
  db: Db;
  verifyToken: (token: string) => TokenUser & { exp?: number };
  log: FastifyBaseLogger;
}

/**
 * Forwards events from Postgres to signed-in dashboards.
 *
 * Workers and API instances publish with NOTIFY. Each API instance listens and
 * sends an event only to clients that are signed in to the event's project. The
 * token arrives in the first message and not in the URL, because URLs end up in
 * access logs.
 */
export async function startLiveUpdates(options: LiveUpdateOptions): Promise<() => Promise<void>> {
  const { server, db, verifyToken, log } = options;
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
  const clients = new Set<Client>();

  const onUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (new URL(request.url ?? "/", "http://localhost").pathname !== "/ws") {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => connect(ws));
  };
  server.on("upgrade", onUpgrade);

  function connect(socket: WebSocket): void {
    const client: Client = { socket, alive: true, session: null };
    clients.add(client);
    const authTimer = setTimeout(() => {
      if (!client.session) socket.close(CLOSE_UNAUTHORIZED, "Sign in first");
    }, AUTH_TIMEOUT_MS);

    socket.on("pong", () => (client.alive = true));
    socket.on("error", (err) => log.debug({ err }, "WebSocket error"));
    socket.on("close", () => {
      clearTimeout(authTimer);
      clients.delete(client);
    });
    socket.on("message", (data) => {
      signIn(client, data.toString()).catch((err) => {
        log.error({ err }, "WebSocket sign-in failed");
        socket.close(1011, "Server error");
      });
    });
  }

  async function signIn(client: Client, raw: string): Promise<void> {
    client.session = null;
    const reject = (reason: string) => client.socket.close(CLOSE_UNAUTHORIZED, reason);
    let user: TokenUser & { exp?: number };
    let projectId: string;
    try {
      const message = authMessage.parse(JSON.parse(raw));
      user = verifyToken(message.token);
      projectId = message.projectId;
    } catch {
      return reject("Invalid or expired token");
    }
    if (!(await findAccess(db, user.id, "project", projectId))) return reject("No access to this project");
    client.session = { userId: user.id, projectId, expiresAt: (user.exp ?? Infinity) * 1000 };
    client.socket.send(JSON.stringify({ type: "ready" }));
  }

  function forward(event: JobFlowEvent): void {
    const payload = JSON.stringify(event);
    for (const { socket, session } of clients) {
      if (session?.projectId === event.projectId && socket.readyState === WebSocket.OPEN) socket.send(payload);
    }
  }

  // Drops dead connections, expired tokens and users who lost their access.
  const checks = setInterval(() => {
    for (const client of clients) {
      if (!client.alive) {
        client.socket.terminate();
        continue;
      }
      client.alive = false;
      client.socket.ping();
      const { session } = client;
      if (!session) continue;
      if (Date.now() >= session.expiresAt) {
        client.socket.close(CLOSE_UNAUTHORIZED, "Token expired");
        continue;
      }
      findAccess(db, session.userId, "project", session.projectId)
        .then((access) => {
          if (!access) client.socket.close(CLOSE_UNAUTHORIZED, "No access to this project");
        })
        .catch((err) => log.warn({ err }, "Could not check WebSocket access"));
    }
  }, CHECK_INTERVAL_MS);

  const subscription = await options.client.listen(EVENT_CHANNEL, (payload) => {
    try {
      forward(JSON.parse(payload) as JobFlowEvent);
    } catch (err) {
      log.error({ err }, "Could not forward an event");
    }
  });

  return async () => {
    clearInterval(checks);
    server.off("upgrade", onUpgrade);
    for (const { socket } of clients) socket.terminate();
    await subscription.unlisten();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
  };
}
