import { toast } from "sonner";
import { getCachedServerInfo, refreshServerInfo, subscribeServerInfo } from "./capabilities";
import { pendingWorkItems } from "./pendingWork";
import { isSavedSessionDraftText } from "./sessionDrafts";

/**
 * Move an open page onto a new web build while the user is away from it.
 *
 * The shell names the build it came from (`<meta name="omnigent-web-build">`) and
 * `/v1/info` names the one the server serves now. When they differ, the page offers a
 * Reload button and reloads by itself the next time the tab is hidden with nothing unsaved.
 */

const RELOAD_TARGETS_KEY = "omnigent:version-reload-targets";
const NOTICE_ID = "omnigent-version-reload";
/** Visibility checks closer together than this are skipped. */
export const VERSION_CHECK_GAP_MS = 30_000;
/** Reconnect checks spread over this window, so tabs reconnecting together don't ask at once. */
export const RECONNECT_JITTER_MS = 3_000;
/** How long the read confirming the new build may take before the reload is skipped. */
export const VERSION_READ_TIMEOUT_MS = 5_000;

const TEXT_INPUT_TYPES = new Set(["text", "search", "email", "url", "tel", "password", "number"]);

export interface VersionReloadOptions {
  /** Whether a reload would drop input kept only in memory: drafts, attachments, sends. */
  hasUnsavedInput: () => boolean;
  /** Reports the live-updates connection; a reconnect triggers a check. */
  subscribeConnection?: (listener: (connected: boolean) => void) => () => void;
}

let options: VersionReloadOptions | null = null;
let loadedBuild: string | null = null;
let pendingBuild: string | null = null;
let noticeShownFor: string | null = null;
let answers = 0;
let reloading = false;
let lastCheckAt = Number.NEGATIVE_INFINITY;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let typedFields = new Set<Element>();
// Input inside an embedded frame is invisible from here, so using one holds the automatic reload.
let usedFrame = false;

/** Builds this tab already reloaded for, or `null` when the record can't be read. */
function reloadTargets(): string[] | null {
  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem(RELOAD_TARGETS_KEY) ?? "[]");
    return Array.isArray(stored) ? stored.filter((v) => typeof v === "string") : [];
  } catch {
    return null;
  }
}

/** Record *target* so this tab never reloads for it again; false if that can't be recorded. */
function recordTarget(target: string): boolean {
  const targets = reloadTargets();
  if (targets === null || targets.includes(target)) return false;
  try {
    sessionStorage.setItem(RELOAD_TARGETS_KEY, JSON.stringify([...targets, target]));
    return true;
  } catch {
    return false;
  }
}

function noteTyping(event: Event): void {
  if (event.target instanceof Element) typedFields.add(event.target);
}

function noteFrameFocus(): void {
  // Focus moving into a frame blurs this window; the frame is the active element by then.
  setTimeout(() => {
    if (document.activeElement instanceof HTMLIFrameElement) usedFrame = true;
  }, 0);
}

function typedText(field: Element): string {
  if (field instanceof HTMLTextAreaElement) return field.value;
  if (field instanceof HTMLInputElement) return TEXT_INPUT_TYPES.has(field.type) ? field.value : "";
  if (!field.closest('[contenteditable]:not([contenteditable="false"])')) return "";
  // CodeMirror keeps one element per line and draws its placeholder inside the editor.
  const lines = field.querySelectorAll(".cm-line");
  const parts = lines.length > 0 ? Array.from(lines) : [field];
  return parts
    .map((part) => {
      const placeholder = part.querySelector(".cm-placeholder")?.textContent ?? "";
      return (part.textContent ?? "").replace(placeholder, "");
    })
    .join("\n");
}

/** Whether a field the user typed into still holds text the reloaded page wouldn't restore. */
function hasTypedText(): boolean {
  for (const field of typedFields) {
    if (!field.isConnected) {
      typedFields.delete(field);
      continue;
    }
    const text = typedText(field);
    if (!text.trim()) continue;
    // A session composer's text is saved as a draft that the reloaded page restores.
    if (field.closest("[data-composer-engine]") && isSavedSessionDraftText(text)) continue;
    return true;
  }
  return false;
}

/** Whether reloading now would lose something the user entered. */
export function hasUnsavedWork(): boolean {
  if (!options) return false;
  return (
    options.hasUnsavedInput() ||
    pendingWorkItems().length > 0 ||
    hasTypedText() ||
    usedFrame ||
    document.activeElement instanceof HTMLIFrameElement
  );
}

/** Reload while hidden; `answered` says the server named the new build just now. */
async function reloadWhileHidden(answered = false): Promise<void> {
  if (reloading || pendingBuild === null || !navigator.onLine || hasUnsavedWork()) return;
  if (!canReloadAutomatically(pendingBuild)) return;
  // Reload only onto a server that answers with the new build now, so the page lands on it.
  if (!answered) {
    const answersBefore = answers;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, VERSION_READ_TIMEOUT_MS);
    });
    await Promise.race([refreshServerInfo().catch(() => undefined), timeout]);
    clearTimeout(timer);
    if (answers === answersBefore) return;
  }
  const target = pendingBuild;
  if (target === null || reloading) return;
  if (document.visibilityState !== "hidden" || hasUnsavedWork()) return;
  if (!recordTarget(target)) return;
  reloading = true;
  location.reload();
}

function reloadOnRequest(): void {
  if (hasUnsavedWork() && !window.confirm("Reload now? Unsaved input on this page will be lost."))
    return;
  // A click can't loop, so it reloads even when the record can't be written.
  if (pendingBuild !== null) recordTarget(pendingBuild);
  reloading = true;
  location.reload();
}

/** Whether this tab may still reload onto *build* by itself. */
function canReloadAutomatically(build: string): boolean {
  return !usedFrame && !(reloadTargets()?.includes(build) ?? true);
}

function showNotice(): void {
  if (pendingBuild === null || noticeShownFor === pendingBuild) return;
  noticeShownFor = pendingBuild;
  toast("A new version is available", {
    id: NOTICE_ID,
    description: canReloadAutomatically(pendingBuild)
      ? "It loads the next time you leave this tab with nothing unsaved."
      : "Reload to use it.",
    duration: Infinity,
    closeButton: true,
    action: { label: "Reload", onClick: reloadOnRequest },
  });
}

/** Take the server's build; `answered` when it comes from a read that just succeeded. */
function noteBuild(build: string | null | undefined, answered: boolean): void {
  if (!options || !build) return;
  answers += 1;
  // A build this tab already reloaded for still gets the notice, just no automatic reload.
  if (build === loadedBuild) {
    pendingBuild = null;
    noticeShownFor = null;
    toast.dismiss(NOTICE_ID);
    return;
  }
  if (build === pendingBuild) return;
  pendingBuild = build;
  if (document.visibilityState === "hidden") void reloadWhileHidden(answered);
  else showNotice();
}

/** Ask the server which build it serves; `force` skips the gap between visibility checks. */
export function checkServerVersion(force = false): void {
  if (!options) return;
  const now = Date.now();
  if (!force && now - lastCheckAt < VERSION_CHECK_GAP_MS) return;
  lastCheckAt = now;
  void refreshServerInfo().catch(() => undefined);
}

function onVisibilityChange(): void {
  if (document.visibilityState === "hidden") {
    void reloadWhileHidden();
    return;
  }
  // A change seen while hidden, but held by unsaved input, still gets its notice.
  showNotice();
  checkServerVersion();
}

/**
 * Watch for a new web build and reload onto it while the tab is hidden. A page whose shell
 * names no build (an embedding, the dev server) never reloads.
 *
 * @returns Stops watching.
 */
export function startVersionReload(watchOptions: VersionReloadOptions): () => void {
  loadedBuild =
    document.querySelector<HTMLMetaElement>('meta[name="omnigent-web-build"]')?.content || null;
  if (loadedBuild === null) return () => {};
  options = watchOptions;
  noteBuild(getCachedServerInfo()?.web_build_id, false);
  const unsubscribeInfo = subscribeServerInfo((info) => noteBuild(info.web_build_id, true));
  let wasConnected = false;
  let disconnected = false;
  const unsubscribeConnection = watchOptions.subscribeConnection?.((connected) => {
    if (!connected) {
      disconnected = wasConnected;
      return;
    }
    wasConnected = true;
    // An upgrade restarts the server, so a reconnect is when a new build shows up.
    if (disconnected && reconnectTimer === null) {
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        checkServerVersion(true);
      }, Math.random() * RECONNECT_JITTER_MS);
    }
    disconnected = false;
  });
  document.addEventListener("input", noteTyping, true);
  window.addEventListener("blur", noteFrameFocus);
  document.addEventListener("visibilitychange", onVisibilityChange);
  return () => {
    unsubscribeInfo();
    unsubscribeConnection?.();
    document.removeEventListener("input", noteTyping, true);
    window.removeEventListener("blur", noteFrameFocus);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    if (reconnectTimer !== null) clearTimeout(reconnectTimer);
    toast.dismiss(NOTICE_ID);
    reconnectTimer = null;
    options = null;
    loadedBuild = null;
    pendingBuild = null;
    noticeShownFor = null;
    answers = 0;
    reloading = false;
    lastCheckAt = Number.NEGATIVE_INFINITY;
    typedFields = new Set();
    usedFrame = false;
  };
}
