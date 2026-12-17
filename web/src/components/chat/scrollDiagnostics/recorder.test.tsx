// Scroll diagnostics on the real transcript list and TanStack Virtual core,
// over the scroll harness; and the switch's cost while it is off.

import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bubble } from "@/lib/renderItems";
import type * as ChatBubblePartsModule from "../chatBubbleParts";
import {
  type MountedTranscript,
  mountTranscript,
  resetTranscriptHarness,
} from "../testing/transcriptHarness";
import { TranscriptFollow } from "../transcriptFollow";
import { writeScrollDiagnosticsEnabled } from "./flag";
import { coarseUserAgent } from "./recorder";
import {
  SCROLL_DIAGNOSTICS_CONSOLE,
  type ScrollDiagnosticsStore,
  memoryStore,
  scrollDiagnosticsConsole,
  setScrollDiagnosticsStoreForTests,
} from "./store";
import { useScrollDiagnostics } from "./useScrollDiagnostics";

// The real core: the test setup's pass-through renders every row.
vi.mock("@tanstack/react-virtual", async (importOriginal) => importOriginal());
vi.mock("../chatBubbleParts", async (importOriginal) => {
  const original = await importOriginal<typeof ChatBubblePartsModule>();
  return {
    ...original,
    BubbleView: ({ bubble }: { bubble: Bubble }) => (
      <div data-testid={original.bubbleKey(bubble)} />
    ),
  };
});

const VIEWPORT = 600;
let conversation = 0;
let mounted: MountedTranscript | null = null;
let store: ScrollDiagnosticsStore;

beforeEach(() => {
  store = memoryStore();
  setScrollDiagnosticsStoreForTests(store);
});

afterEach(() => {
  cleanup();
  resetTranscriptHarness(mounted);
  mounted = null;
  writeScrollDiagnosticsEnabled(false);
  setScrollDiagnosticsStoreForTests(null);
  Reflect.deleteProperty(window, SCROLL_DIAGNOSTICS_CONSOLE);
});

const user = (index: number): Bubble => ({
  kind: "user",
  itemId: `m-${index}`,
  content: [{ type: "input_text", text: `private text ${index}` }],
});

async function mount(count: number) {
  conversation += 1;
  mounted = await mountTranscript(
    {
      bubbles: Array.from({ length: count }, (_, index) => user(index)),
      conversationId: `diagnostics-${conversation}`,
    },
    { viewport: VIEWPORT, heightOf: (key) => (key.startsWith("user:m-") ? 200 : undefined) },
  );
  await mounted.settle();
  return mounted;
}

describe("on the transcript", () => {
  it("records a shift of the reader's view while escaped, and not the reader's own wheel", async () => {
    writeScrollDiagnosticsEnabled(true);
    const { h, follow, frames, settle } = await mount(60);
    expect(follow().following).toBe(true);
    h.wheel(-1500);
    await settle();
    expect(follow().following).toBe(false);
    await frames(30);
    expect(await store.list()).toEqual([]);

    // Something other than the reader moves the pane 10px.
    act(() => {
      h.pane().scrollTop = h.pane().scrollTop + 10;
    });
    // The record waits for a second of what follows.
    await frames(80);
    const records = await store.list();
    expect(records.map((record) => record.kind)).toEqual(["escaped-shift"]);
    expect(records[0]!.details.shift).toBe(-10);
    expect(records[0]!.sessionId).toBe(`diagnostics-${conversation}`);
    expect(records[0]!.events.some((event) => event.type === "input")).toBe(true);
    // Row keys and kinds, never the content.
    expect(JSON.stringify(records)).not.toContain("private text");
    expect(scrollDiagnosticsConsole()?.enabled()).toBe(true);
  });

  it.each(["PageUp", "ArrowUp"])(
    "takes %s after an idle stretch for the reader's escape",
    async (key) => {
      writeScrollDiagnosticsEnabled(true);
      const { h, follow, frames, settle } = await mount(60);
      expect(follow().following).toBe(true);
      // Long enough that no earlier input or app move explains anything.
      await frames(120);
      // The controller hears the key before the recorder's listener does.
      h.key(key, { scrollBy: key === "PageUp" ? -600 : -40 });
      await settle();
      expect(follow().following).toBe(false);
      await frames(80);
      expect(await store.list()).toEqual([]);
    },
  );

  it("records a row above the reader that the core corrects as nothing, and one left uncorrected", async () => {
    writeScrollDiagnosticsEnabled(true);
    const { h, follow, frames, settle } = await mount(60);
    h.wheel(-1500);
    await settle();
    expect(follow().following).toBe(false);
    await frames(30);
    const above = [...h.pane().querySelectorAll<HTMLElement>("[data-bubble-key]")]
      .filter((row) => h.viewportTop(row) + 200 < -10)
      .at(-1)!;
    const key = above.dataset.bubbleKey!;

    // The row re-measures 60px taller while sampling runs: the next sample sees
    // the rows below it moved before the core's correction, which lands before paint.
    act(() => {
      h.pane().dispatchEvent(new Event("scroll"));
    });
    await frames(1);
    h.setHeight(key, 260);
    await frames(80);
    expect(await store.list()).toEqual([]);

    // The same change with no correction: something writes the old position back.
    const before = h.pane().scrollTop;
    h.setHeight(key, 320);
    await frames(1);
    act(() => {
      h.pane().scrollTop = before;
    });
    await frames(80);
    const records = await store.list();
    expect(records.map((record) => record.kind)).toEqual(["escaped-shift"]);
    // The buffer names the writer of the first correction and the rule that asked for it.
    const events = records[0]!.events;
    expect(events).toContainEqual(
      expect.objectContaining({ type: "adjust", key, delta: 60, adjusted: true, rule: "above" }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({ type: "write", adjustments: expect.any(Number) }),
    );
  });

  it("records nothing and installs nothing while off", async () => {
    const { h, frames } = await mount(60);
    h.wheel(-1500);
    await frames(30);
    act(() => {
      h.pane().scrollTop = h.pane().scrollTop + 10;
    });
    await frames(80);
    expect(await store.list()).toEqual([]);
    expect(scrollDiagnosticsConsole()).toBeUndefined();
  });
});

function Probe({ el, follow }: { el: HTMLElement; follow: TranscriptFollow }) {
  useScrollDiagnostics({
    scrollEl: el,
    follow,
    conversationId: "c",
    sessionId: () => "c",
    history: () => ({ more: false, loading: false }),
    list: () => ({ header: null, rows: null }),
    unvirtualized: () => false,
  });
  return null;
}

function Host({
  el,
  follow,
  shown,
}: {
  el: HTMLElement;
  follow: TranscriptFollow;
  shown: boolean;
}) {
  return shown ? <Probe el={el} follow={follow} /> : null;
}

describe("while off", () => {
  it("attaches no listener, observer, frame or probe", () => {
    const el = document.createElement("div");
    document.body.append(el);
    const follow = new TranscriptFollow();
    // React's own root listeners are added here, before the spies.
    const view = render(<Host el={el} follow={follow} shown={false} />);
    const added = vi.spyOn(EventTarget.prototype, "addEventListener");
    const removed = vi.spyOn(EventTarget.prototype, "removeEventListener");
    const frame = vi.spyOn(window, "requestAnimationFrame");
    const observers = vi.fn();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor() {
          observers();
        }
        observe() {}
        disconnect() {}
      },
    );
    const setProbe = vi.spyOn(follow, "setProbe");
    try {
      view.rerender(<Host el={el} follow={follow} shown />);
      expect(added).not.toHaveBeenCalled();
      expect(frame).not.toHaveBeenCalled();
      expect(observers).not.toHaveBeenCalled();
      expect(setProbe).not.toHaveBeenCalled();

      // On: it attaches; off again: it takes all of it back.
      act(() => {
        writeScrollDiagnosticsEnabled(true);
      });
      expect(added).toHaveBeenCalled();
      expect(observers).toHaveBeenCalled();
      expect(setProbe).toHaveBeenCalledTimes(1);
      act(() => {
        writeScrollDiagnosticsEnabled(false);
      });
      expect(removed.mock.calls.length).toBe(added.mock.calls.length);
      view.unmount();
    } finally {
      vi.unstubAllGlobals();
      el.remove();
    }
  });
});

it.each([
  [
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) omnigent/1.2.3 Chrome/138.0.7204.243 Electron/37.4.0 Safari/537.36",
    "Electron 37 / macOS",
  ],
  [
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
    "Safari 18 / iOS",
  ],
  ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15", "WebKit / iOS"],
  [
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Chrome 131 / Linux",
  ],
])("coarse user agent %#", (userAgent, expected) => {
  expect(coarseUserAgent(userAgent)).toBe(expected);
});
