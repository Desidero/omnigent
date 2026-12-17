// Whether this device logs transcript scroll anomalies. One switch for every
// session, kept in this site's localStorage, off by default. Settings and the
// console change it; a change reaches this page's transcripts at once and other
// windows when they reload.

import { useSyncExternalStore } from "react";

export const SCROLL_DIAGNOSTICS_KEY = "omnigent.transcriptScrollDiagnostics.v1";

const listeners = new Set<() => void>();
/** Read once per page: every transcript render asks. */
let cached: boolean | null = null;

/** Whether the switch is on; off where storage is missing or refused. */
export function readScrollDiagnosticsEnabled(): boolean {
  if (cached === null) {
    try {
      cached = window.localStorage.getItem(SCROLL_DIAGNOSTICS_KEY) === "on";
    } catch {
      cached = false;
    }
  }
  return cached;
}

/** Turn logging on or off on this device. False where storage refused it. */
export function writeScrollDiagnosticsEnabled(enabled: boolean): boolean {
  try {
    if (enabled) window.localStorage.setItem(SCROLL_DIAGNOSTICS_KEY, "on");
    else window.localStorage.removeItem(SCROLL_DIAGNOSTICS_KEY);
  } catch {
    return false;
  }
  cached = enabled;
  for (const listener of [...listeners]) listener();
  return true;
}

/** Read storage again on the next read, for tests that clear it. */
export function forgetScrollDiagnosticsFlagForTests(): void {
  cached = null;
}

/** Hear changes made on this page. No DOM listener: nothing runs while nobody changes it. */
export function subscribeScrollDiagnosticsEnabled(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useScrollDiagnosticsEnabled(): boolean {
  return useSyncExternalStore(
    subscribeScrollDiagnosticsEnabled,
    readScrollDiagnosticsEnabled,
    () => false,
  );
}
