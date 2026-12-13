import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ServerInfo } from "./capabilities";

const server = vi.hoisted(() => ({
  build: "old" as string | null,
  up: true,
  cached: null as { web_build_id: string | null } | null,
  listeners: new Set<(info: ServerInfo) => void>(),
  reads: 0,
  shareNext: false,
  inFlight: null as Promise<unknown> | null,
}));

vi.mock("./capabilities", () => ({
  getCachedServerInfo: () => server.cached,
  subscribeServerInfo: (listener: (info: ServerInfo) => void) => {
    server.listeners.add(listener);
    return () => server.listeners.delete(listener);
  },
  refreshServerInfo: async () => {
    if (server.inFlight) return server.inFlight;
    server.reads += 1;
    // Failed reads keep the old copy and notify no one, like the real cache.
    if (!server.up) return server.cached;
    server.cached = { web_build_id: server.build };
    // Listeners run before the shared read settles, as in capabilities.ts.
    const settled = Promise.resolve(server.cached);
    if (server.shareNext) server.inFlight = settled;
    for (const listener of server.listeners) listener(server.cached as ServerInfo);
    server.inFlight = null;
    server.shareNext = false;
    return settled;
  },
}));

const toasts = vi.hoisted(() => ({ show: vi.fn(), dismiss: vi.fn() }));
vi.mock("sonner", () => ({ toast: Object.assign(toasts.show, { dismiss: toasts.dismiss }) }));

import { registerPendingWork, resetPendingWork } from "./pendingWork";
import {
  RECONNECT_JITTER_MS,
  VERSION_CHECK_GAP_MS,
  checkServerVersion,
  startVersionReload,
} from "./versionReload";

const TARGETS_KEY = "omnigent:version-reload-targets";
const reload = vi.fn();
const page = { unsavedInput: false };
let connection: ((connected: boolean) => void) | null = null;
let stop: () => void = () => {};

function start(loadedBuild: string | null = "old") {
  document.head.querySelector('meta[name="omnigent-web-build"]')?.remove();
  if (loadedBuild !== null) {
    const meta = document.createElement("meta");
    meta.name = "omnigent-web-build";
    meta.content = loadedBuild;
    document.head.append(meta);
  }
  stop = startVersionReload({
    hasUnsavedInput: () => page.unsavedInput,
    subscribeConnection: (listener) => {
      connection = listener;
      return () => {
        connection = null;
      };
    },
  });
}

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", { configurable: true, value: state });
  document.dispatchEvent(new Event("visibilitychange"));
}

/** The server moves to a new build and this tab hears about it. */
async function upgradeServer(build = "new") {
  server.build = build;
  checkServerVersion(true);
  await vi.advanceTimersByTimeAsync(0);
}

/** The user switches away; any confirm read settles. */
async function hideTab() {
  setVisibility("hidden");
  await vi.advanceTimersByTimeAsync(0);
}

function typeInto(field: HTMLElement, text: string) {
  if (field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement) field.value = text;
  else field.textContent = text;
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  server.build = "old";
  server.up = true;
  server.cached = { web_build_id: "old" };
  server.listeners.clear();
  server.reads = 0;
  server.shareNext = false;
  server.inFlight = null;
  page.unsavedInput = false;
  resetPendingWork();
  reload.mockReset();
  toasts.show.mockReset();
  toasts.dismiss.mockReset();
  vi.stubGlobal("location", { reload });
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  sessionStorage.clear();
});

afterEach(() => {
  stop();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("version reload", () => {
  it("waits for the tab to be hidden, offering a Reload button meanwhile", async () => {
    start();
    await upgradeServer();

    expect(reload).not.toHaveBeenCalled();
    expect(toasts.show).toHaveBeenCalledTimes(1);
    expect(toasts.show.mock.calls[0][1].action.label).toBe("Reload");

    await hideTab();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(JSON.parse(sessionStorage.getItem(TARGETS_KEY) ?? "[]")).toEqual(["new"]);
  });

  it("reloads from the button on request, asking first if input would be lost", async () => {
    start();
    await upgradeServer();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    page.unsavedInput = true;

    toasts.show.mock.calls[0][1].action.onClick();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();

    page.unsavedInput = false;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    toasts.show.mock.calls[0][1].action.onClick();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("reloads at once when the change is seen while hidden", async () => {
    start();
    setVisibility("hidden");
    await upgradeServer();

    expect(reload).toHaveBeenCalledTimes(1);
    expect(toasts.show).not.toHaveBeenCalled();
  });

  it("takes the answer that revealed the change as confirmation", async () => {
    start();
    setVisibility("hidden");
    // Like the real cache, a refresh while that read is in flight shares it.
    server.shareNext = true;
    await upgradeServer();

    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("does nothing while the build is unchanged or the shell names none", async () => {
    start();
    await upgradeServer("old");
    await hideTab();
    expect(reload).not.toHaveBeenCalled();
    stop();

    start(null);
    await upgradeServer("new");
    await hideTab();
    expect(reload).not.toHaveBeenCalled();
    expect(toasts.show).not.toHaveBeenCalled();
  });

  it("holds while something unsaved would be lost, then reloads on a later hide", async () => {
    start();
    await upgradeServer();
    page.unsavedInput = true;

    await hideTab();
    expect(reload).not.toHaveBeenCalled();

    setVisibility("visible");
    page.unsavedInput = false;
    await hideTab();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("holds for text typed into a field, but not for a saved composer draft", async () => {
    start();
    await upgradeServer();
    const composer = document.createElement("div");
    composer.dataset.composerEngine = "codemirror";
    const editor = document.createElement("div");
    editor.setAttribute("contenteditable", "true");
    composer.append(editor);
    const rename = document.createElement("input");
    document.body.append(composer, rename);

    typeInto(rename, "new title");
    await hideTab();
    expect(reload).not.toHaveBeenCalled();

    // A new session's composer: its text is in no saved draft.
    rename.remove();
    typeInto(editor, "half a\nthought");
    setVisibility("visible");
    await hideTab();
    expect(reload).not.toHaveBeenCalled();

    sessionStorage.setItem("omnigent.sessionDrafts", JSON.stringify({ s1: "half a thought" }));
    setVisibility("visible");
    await hideTab();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("reads a multi-line CodeMirror draft line by line", async () => {
    start();
    await upgradeServer();
    const composer = document.createElement("div");
    composer.dataset.composerEngine = "codemirror";
    const editor = document.createElement("div");
    editor.setAttribute("contenteditable", "true");
    for (const text of ["first line", "second line"]) {
      const line = document.createElement("div");
      line.className = "cm-line";
      line.textContent = text;
      editor.append(line);
    }
    composer.append(editor);
    document.body.append(composer);
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    sessionStorage.setItem(
      "omnigent.sessionDrafts",
      JSON.stringify({ s1: "first line\nsecond line" }),
    );

    await hideTab();
    expect(reload).toHaveBeenCalledTimes(1);
    composer.remove();
  });

  it("holds for registered pending work", async () => {
    start();
    await upgradeServer();
    const release = registerPendingWork({ kind: "file", name: "notes.md" });

    await hideTab();
    expect(reload).not.toHaveBeenCalled();

    release();
    setVisibility("visible");
    await hideTab();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("ignores a checkbox and an emptied field", async () => {
    start();
    await upgradeServer();
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    const search = document.createElement("textarea");
    document.body.append(checkbox, search);
    typeInto(checkbox, "on");
    typeInto(search, "");

    await hideTab();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("reloads only onto a server that answers now", async () => {
    start();
    await upgradeServer();
    // The cache still says "new", but the server is down.
    server.up = false;

    await hideTab();
    expect(reload).not.toHaveBeenCalled();

    server.up = true;
    setVisibility("visible");
    await hideTab();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("shows the notice on return when unsaved input held a hidden reload", async () => {
    start();
    setVisibility("hidden");
    page.unsavedInput = true;
    await upgradeServer();
    expect(toasts.show).not.toHaveBeenCalled();

    setVisibility("visible");
    expect(toasts.show).toHaveBeenCalledTimes(1);
  });

  it("reloads at most once per build, so replicas on mixed builds can't loop", async () => {
    sessionStorage.setItem(TARGETS_KEY, JSON.stringify(["new"]));
    start();
    await upgradeServer();
    await hideTab();

    expect(reload).not.toHaveBeenCalled();
    // A reload that landed on a stale replica's shell still offers the button.
    expect(toasts.show).toHaveBeenCalledWith(
      "A new version is available",
      expect.objectContaining({ description: "Reload to use it." }),
    );
  });

  it("holds while focus is inside a frame, and after the user has used one", async () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    frame.focus();
    start();
    await upgradeServer();
    await hideTab();
    expect(reload).not.toHaveBeenCalled();

    window.dispatchEvent(new Event("blur"));
    await vi.advanceTimersByTimeAsync(0);
    frame.blur();
    setVisibility("visible");
    await hideTab();
    expect(reload).not.toHaveBeenCalled();
    frame.remove();

    // Back on the page, the notice no longer promises an automatic reload.
    server.build = "newer";
    setVisibility("visible");
    checkServerVersion(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(toasts.show).toHaveBeenLastCalledWith(
      "A new version is available",
      expect.objectContaining({ description: "Reload to use it." }),
    );
  });

  it("never reloads when sessionStorage can't record the reload", async () => {
    start();
    await upgradeServer();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });

    await hideTab();
    expect(reload).not.toHaveBeenCalled();
  });

  it("offers only the button when sessionStorage can't be read", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    start();
    await upgradeServer();
    expect(toasts.show).toHaveBeenCalledTimes(1);

    await hideTab();
    expect(reload).not.toHaveBeenCalled();
  });

  it("checks after a reconnect and when the tab is shown, at most every gap", async () => {
    start();
    connection?.(true);
    connection?.(false);
    connection?.(true);
    await vi.advanceTimersByTimeAsync(RECONNECT_JITTER_MS);
    expect(server.reads).toBe(1);

    setVisibility("visible");
    await vi.advanceTimersByTimeAsync(0);
    expect(server.reads).toBe(1);
    vi.advanceTimersByTime(VERSION_CHECK_GAP_MS);
    setVisibility("visible");
    await vi.advanceTimersByTimeAsync(0);
    expect(server.reads).toBe(2);
  });

  it("drops the notice when the server goes back to the loaded build", async () => {
    start();
    await upgradeServer();
    await upgradeServer("old");

    expect(toasts.dismiss).toHaveBeenCalled();
    await hideTab();
    expect(reload).not.toHaveBeenCalled();
  });
});
