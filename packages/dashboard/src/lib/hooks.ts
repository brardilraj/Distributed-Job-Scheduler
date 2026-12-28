import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import type { JobFlowEvent, Jsonify } from "@job-scheduler/shared";
import { api } from "../api/client";
import { useLive } from "./live";

/** At most one refetch in this time, however many events arrive. */
const REFETCH_EVERY_MS = 500;

export interface ApiState<T> {
  data: T | undefined;
  error: Error | null;
  /** The data belongs to the previous path. Show it dimmed instead of flashing. */
  stale: boolean;
  reload: () => void;
}

/** Loads `path`, and loads it again when a live event matches `on`. */
export function useApi<T>(path: string, on?: (event: JobFlowEvent) => boolean): ApiState<Jsonify<T>> {
  const { subscribe, epoch } = useLive();
  const [state, setState] = useState<{ path: string; data?: Jsonify<T>; error: Error | null }>({ path, error: null });
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  const loading = useRef(false);

  useEffect(() => {
    const abort = new AbortController();
    loading.current = true;
    api<Jsonify<T>>("GET", path, undefined, abort.signal).then(
      (data) => {
        if (abort.signal.aborted) return;
        loading.current = false;
        setState({ path, data, error: null });
      },
      (error: Error) => {
        if (abort.signal.aborted) return;
        loading.current = false;
        // Keep showing what we have when only a refresh fails.
        setState((s) => ({ path, data: s.path === path ? s.data : undefined, error }));
      }
    );
    return () => abort.abort();
  }, [path, version, epoch]);

  const matches = useRef(on);
  matches.current = on;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refetch = () => {
      // Reloading cancels the request that is running. With a slow API and steady
      // events, nothing would ever arrive, so let it finish first.
      if (loading.current) {
        timer = setTimeout(refetch, REFETCH_EVERY_MS);
        return;
      }
      timer = undefined;
      reload();
    };
    const unsubscribe = subscribe((event) => {
      if (!timer && matches.current?.(event)) timer = setTimeout(refetch, REFETCH_EVERY_MS);
    });
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, [subscribe, reload]);

  return { data: state.data, error: state.error, stale: state.path !== path, reload };
}

/** Runs one user action at a time and keeps its error for the page to show. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const run = useCallback(async (action: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await action();
      return true;
    } catch (err) {
      setError(err as Error);
      return false;
    } finally {
      setBusy(false);
    }
  }, []);
  return { run, busy, error };
}

/** The current time, updated so that "5 s ago" stays true. */
export function useNow(everyMs = 5000): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  return now;
}

/**
 * Scrolls to the element in the URL hash and marks it, once it exists. The
 * browser does this itself only for full page loads.
 */
export function useHashTarget(ready: boolean): void {
  const { hash, key } = useLocation();
  useEffect(() => {
    if (!ready || !hash) return;
    const element = document.getElementById(hash.slice(1));
    if (!element) return;
    element.classList.add("is-target");
    element.scrollIntoView({ block: "center" });
    element.focus({ preventScroll: true });
    return () => element.classList.remove("is-target");
  }, [hash, key, ready]);
}

export function usePageTitle(title: string): void {
  useEffect(() => {
    document.title = `${title} · JobFlow`;
  }, [title]);
}
