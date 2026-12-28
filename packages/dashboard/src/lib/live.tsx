import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { JobFlowEvent } from "@job-scheduler/shared";
import { tokenStore } from "../api/client";

type Listener = (event: JobFlowEvent) => void;
interface Live {
  connected: boolean;
  /** Goes up with each connection, so that pages can catch up on what they missed. */
  epoch: number;
  subscribe: (listener: Listener) => () => void;
}
const Context = createContext<Live | null>(null);

const UNAUTHORIZED = 4401;

/** One WebSocket for the selected project. It reconnects with growing waits. */
export function LiveProvider({ projectId, children }: { projectId: string; children: ReactNode }) {
  const [connection, setConnection] = useState({ connected: false, epoch: 0 });
  const listeners = useRef(new Set<Listener>());

  useEffect(() => {
    let socket: WebSocket | null = null;
    let timer: ReturnType<typeof setTimeout>;
    let failures = 0;
    let stopped = false;

    const connect = () => {
      const scheme = window.location.protocol === "https:" ? "wss" : "ws";
      const current = new WebSocket(`${scheme}://${window.location.host}/ws`);
      socket = current;
      current.onopen = () => current.send(JSON.stringify({ type: "auth", token: tokenStore.get(), projectId }));
      current.onmessage = (message) => {
        const data = JSON.parse(String(message.data)) as JobFlowEvent | { type: "ready" };
        if (data.type === "ready") {
          failures = 0;
          setConnection((c) => ({ connected: true, epoch: c.epoch + 1 }));
          return;
        }
        for (const listener of listeners.current) listener(data);
      };
      current.onclose = (event) => {
        if (stopped) return;
        setConnection((c) => ({ ...c, connected: false }));
        const wait = event.code === UNAUTHORIZED ? 30_000 : Math.min(1000 * 2 ** failures++, 30_000);
        timer = setTimeout(connect, wait);
      };
    };
    // Not at once: React's strict mode mounts twice in development, and closing
    // a socket that is still connecting logs an error.
    timer = setTimeout(connect, 0);
    return () => {
      stopped = true;
      clearTimeout(timer);
      socket?.close();
      setConnection((c) => ({ ...c, connected: false }));
    };
  }, [projectId]);

  const value = useMemo<Live>(
    () => ({
      ...connection,
      subscribe: (listener) => {
        listeners.current.add(listener);
        return () => void listeners.current.delete(listener);
      },
    }),
    [connection]
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useLive(): Live {
  const live = useContext(Context);
  if (!live) throw new Error("useLive needs a LiveProvider");
  return live;
}
