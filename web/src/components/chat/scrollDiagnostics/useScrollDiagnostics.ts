// Scroll diagnostics for one transcript, while the device's switch is on.
// Off, it attaches nothing: no listeners, no observers, no animation frames.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useServerInfo } from "@/lib/CapabilitiesContext";
import type { TranscriptFollow } from "../transcriptFollow";
import { useScrollDiagnosticsEnabled } from "./flag";
import { type RecorderContext, ScrollDiagnosticsRecorder, markScrollDiagnostics } from "./recorder";
import { installScrollDiagnosticsConsole } from "./store";

export interface ScrollDiagnosticsOptions extends Omit<RecorderContext, "appVersion"> {
  scrollEl: HTMLElement | null;
  follow: TranscriptFollow | null;
  conversationId: string | null | undefined;
}

/** The recorder while logging is on and the pane exists; null otherwise. */
export function useScrollDiagnostics(
  options: ScrollDiagnosticsOptions,
): ScrollDiagnosticsRecorder | null {
  const enabled = useScrollDiagnosticsEnabled();
  const { scrollEl, follow, conversationId } = options;
  const info = useServerInfo();
  const appVersion = info === "loading" ? null : info.server_version;
  const appVersionRef = useRef(appVersion);
  appVersionRef.current = appVersion;
  // The context is read live, so the recorder outlives renders.
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const [recorder, setRecorder] = useState<ScrollDiagnosticsRecorder | null>(null);
  useEffect(() => {
    if (!enabled || !scrollEl || !follow) return;
    installScrollDiagnosticsConsole(markScrollDiagnostics);
    const context: RecorderContext = {
      sessionId: () => optionsRef.current.sessionId(),
      appVersion: () => appVersionRef.current,
      history: () => optionsRef.current.history(),
      list: () => optionsRef.current.list(),
      unvirtualized: () => optionsRef.current.unvirtualized(),
    };
    const next = new ScrollDiagnosticsRecorder(context);
    const detach = next.attach(scrollEl, follow);
    setRecorder(next);
    return () => {
      detach();
      setRecorder(null);
    };
  }, [enabled, scrollEl, follow]);
  const seenConversationRef = useRef(conversationId);
  // In the commit that switches, before a frame samples the new conversation.
  useLayoutEffect(() => {
    if (seenConversationRef.current === conversationId) return;
    seenConversationRef.current = conversationId;
    recorder?.note({ type: "reset", reason: "conversation" });
  }, [conversationId, recorder]);
  return recorder;
}
