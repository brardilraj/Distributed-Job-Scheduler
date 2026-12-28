import { useSyncExternalStore } from "react";

export type ThemeChoice = "system" | "light" | "dark";
const KEY = "jobflow.theme";
const system = window.matchMedia("(prefers-color-scheme: dark)");
const listeners = new Set<() => void>();

let choice = (localStorage.getItem(KEY) as ThemeChoice | null) ?? "system";
const resolve = (): "light" | "dark" => (choice === "system" ? (system.matches ? "dark" : "light") : choice);

function apply(): void {
  document.documentElement.dataset.theme = resolve();
  for (const listener of listeners) listener();
}
system.addEventListener("change", apply);
apply();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export function useTheme() {
  const theme = useSyncExternalStore(subscribe, resolve);
  const selected = useSyncExternalStore(subscribe, () => choice);
  return {
    theme,
    choice: selected,
    setTheme: (next: ThemeChoice) => {
      choice = next;
      localStorage.setItem(KEY, next);
      apply();
    },
  };
}
