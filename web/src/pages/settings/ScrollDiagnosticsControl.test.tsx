import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  forgetScrollDiagnosticsFlagForTests,
  writeScrollDiagnosticsEnabled,
} from "@/components/chat/scrollDiagnostics/flag";
import {
  type ScrollDiagnosticsRecord,
  memoryStore,
  pageStore,
  setScrollDiagnosticsStoreForTests,
} from "@/components/chat/scrollDiagnostics/store";

import { ScrollDiagnosticsControl } from "./ScrollDiagnosticsControl";

const toasts = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: toasts }));

const markScrollDiagnostics = vi.hoisted(() => vi.fn<(note?: string) => Promise<number>>());
vi.mock("@/components/chat/scrollDiagnostics/recorder", () => ({ markScrollDiagnostics }));

const record: ScrollDiagnosticsRecord = {
  at: "2026-01-02T03:04:05.000Z",
  kind: "escaped-shift",
  details: {},
  repeats: 0,
  sessionId: null,
  appVersion: null,
  platform: { app: "browser", ua: "Chrome 131 / macOS" },
  display: { dpr: 1, zoom: 1, visualScale: 1, pane: null },
  events: [],
  truncatedEvents: 0,
  bytes: 0,
};

/** An IndexedDB that refuses to open, as in some private windows. */
const refusing = {
  open: () => {
    const req = {} as IDBOpenDBRequest;
    queueMicrotask(() => req.onerror?.(new Event("error")));
    return req;
  },
} as unknown as IDBFactory;

async function renderControl() {
  render(<ScrollDiagnosticsControl />, { wrapper: MemoryRouter });
  // The summary loads after the first render.
  await act(async () => {});
}

beforeEach(() => {
  forgetScrollDiagnosticsFlagForTests();
  writeScrollDiagnosticsEnabled(true);
});

afterEach(() => {
  cleanup();
  writeScrollDiagnosticsEnabled(false);
  setScrollDiagnosticsStoreForTests(null);
  markScrollDiagnostics.mockReset();
  for (const toast of Object.values(toasts)) toast.mockReset();
});

describe("ScrollDiagnosticsControl", () => {
  it("reports a manual save once it is stored, and one that failed as a failure", async () => {
    setScrollDiagnosticsStoreForTests(memoryStore());
    await renderControl();
    const save = screen.getByRole("button", { name: "Save last 15 s of scroll diagnostics" });

    markScrollDiagnostics.mockResolvedValueOnce(1);
    await act(async () => fireEvent.click(save));
    expect(toasts.success).toHaveBeenCalledWith("Saved the last 15 seconds of scrolling");

    markScrollDiagnostics.mockRejectedValueOnce(new Error("quota"));
    await act(async () => fireEvent.click(save));
    expect(toasts.error).toHaveBeenCalledWith("Couldn't save scroll diagnostics");
    expect(toasts.success).toHaveBeenCalledTimes(1);
  });

  it("says when storage is unavailable, and that Clear left earlier records on disk", async () => {
    const store = pageStore(refusing);
    await store.add(record);
    setScrollDiagnosticsStoreForTests(store);
    await renderControl();
    expect(screen.getByText(/^1 record, .*Storage is unavailable in this browser/)).toBeTruthy();

    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Clear scroll diagnostics" })),
    );
    expect(toasts.success).not.toHaveBeenCalled();
    expect(toasts.warning).toHaveBeenCalledWith(expect.stringMatching(/may still be on disk/));
    expect(screen.getByText(/^Nothing recorded yet\. Storage is unavailable/)).toBeTruthy();
  });
});
