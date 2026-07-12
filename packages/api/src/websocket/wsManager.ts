// @ts-nocheck
import { WebSocket, WebSocketServer } from "ws";
import pino from "pino";

const log = pino({ name: "websocket" });

interface WSMessage {
  type: string;
  data: unknown;
}

interface Subscription {
  projectId?: string;
  queueId?: string;
}

interface ExtendedWebSocket extends WebSocket {
  isAlive: boolean;
  subscriptions: Subscription;
}

class WSManager {
  private wss: WebSocketServer | null = null;
  private clients: Set<ExtendedWebSocket> = new Set();

  initialize(port: number): void {
    this.wss = new WebSocketServer({ port });

    this.wss.on("connection", (ws: WebSocket) => {
      const client = ws as ExtendedWebSocket;
      client.isAlive = true;
      client.subscriptions = {};
      this.clients.add(client);

      log.info({ clientCount: this.clients.size }, "WebSocket client connected");

      client.on("pong", () => {
        client.isAlive = true;
      });

      client.on("message", (data: Buffer) => {
        try {
          const msg = JSON.parse(data.toString()) as { type: string; payload: Subscription };
          if (msg.type === "subscribe") {
            client.subscriptions = msg.payload;
            client.send(JSON.stringify({ type: "subscribed", data: msg.payload }));
          }
        } catch {
          // Ignore malformed messages
        }
      });

      client.on("close", () => {
        this.clients.delete(client);
        log.info({ clientCount: this.clients.size }, "WebSocket client disconnected");
      });

      // Send welcome message
      client.send(JSON.stringify({ type: "connected", data: { timestamp: new Date() } }));
    });

    // Heartbeat ping to detect dead connections
    setInterval(() => {
      this.clients.forEach((ws) => {
        if (!ws.isAlive) {
          ws.terminate();
          this.clients.delete(ws);
          return;
        }
        ws.isAlive = false;
        ws.ping();
      });
    }, 30000);

    log.info({ port }, "WebSocket server started");
  }

  broadcast(message: WSMessage, filter?: Subscription): void {
    const payload = JSON.stringify({ ...message, timestamp: new Date() });

    this.clients.forEach((client) => {
      if (client.readyState !== WebSocket.OPEN) return;

      // Apply subscription filter
      if (filter?.projectId && client.subscriptions.projectId !== filter.projectId) return;
      if (filter?.queueId && client.subscriptions.queueId !== filter.queueId) return;

      try {
        client.send(payload);
      } catch (err) {
        log.warn({ err }, "Failed to send WS message");
        this.clients.delete(client);
      }
    });
  }

  getClientCount(): number {
    return this.clients.size;
  }

  close(): void {
    this.wss?.close();
  }
}

export const wsManager = new WSManager();
