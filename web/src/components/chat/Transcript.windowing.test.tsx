import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { type ReactNode, StrictMode, useMemo } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type * as ChatBubblePartsModule from "./chatBubbleParts";
import type * as ReactVirtualModule from "@tanstack/react-virtual";
import type { Bubble } from "@/lib/renderItems";
import { useChatStore } from "@/store/chatStore";
import { type TranscriptGeometry, VirtualBubbleList } from "./Transcript";
import { TranscriptFollow, TranscriptScrollContext } from "./transcriptFollow";

const virtualizerState = vi.hoisted(() => ({
  current: null as ReturnType<typeof ReactVirtualModule.useVirtualizer> | null,
}));
vi.mock("@tanstack/react-virtual", async (importOriginal) => {
  const original = await importOriginal<typeof ReactVirtualModule>();
  return {
    ...original,
    useVirtualizer: (...args: Parameters<typeof original.useVirtualizer>) => {
      const instance = original.useVirtualizer(...args);
      virtualizerState.current = instance;
      return instance;
    },
  };
});
vi.mock("./chatBubbleParts", async (importOriginal) => ({
  ...(await importOriginal<typeof ChatBubblePartsModule>()),
  BubbleView: () => <div />,
}));

// The transcript's follow controller, attached to the test's scroller.
let follow = new TranscriptFollow();
let detachFollow: (() => void) | null = null;

const viewport = 500;
const rowHeight = 140;
const gap = 16;
const bubbles = (session: string) =>
  Array.from({ length: 100 }, (_, index): Bubble => ({
    kind: "user",
    itemId: `${session}-${index}`,
    content: [{ type: "input_text", text: `${session} message ${index}` }],
  }));

function makeScroller(height = rowHeight) {
  const scrollEl = document.createElement("div");
  scrollEl.dataset.testScroller = "";
  document.body.append(scrollEl);
  let top = 0;
  Object.defineProperties(scrollEl, {
    clientHeight: { value: viewport },
    offsetHeight: { value: viewport },
    offsetWidth: { value: 800 },
    scrollHeight: {
      get: () => {
        const wrapper = scrollEl.firstElementChild as HTMLElement | null;
        if (!wrapper) return viewport;
        // The list: an empty header, then the mounted rows at their offset.
        const rows = wrapper.querySelector<HTMLElement>("[data-bubble-key]")?.parentElement;
        const count = wrapper.querySelectorAll("[data-bubble-key]").length;
        // The row block reaches the total size through its minimum height.
        return Math.max(
          viewport,
          parseFloat(rows?.style.marginTop || "0") +
            Math.max(
              parseFloat(rows?.style.minHeight || "0"),
              count * height + Math.max(0, count - 1) * gap,
            ),
        );
      },
    },
    scrollTop: {
      get: () => top,
      set: (value: number) => {
        top = Math.max(0, Math.min(value, scrollEl.scrollHeight - viewport));
      },
    },
  });
  scrollEl.getBoundingClientRect = () => ({ top: 0, height: viewport, width: 800 }) as DOMRect;
  scrollEl.scrollTo = (options) => {
    if (typeof options === "object" && options.top !== undefined) scrollEl.scrollTop = options.top;
  };
  detachFollow = follow.attach(scrollEl, scrollEl);
  return scrollEl;
}

function stubRowRects(height = rowHeight) {
  const originalRect = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.hasAttribute("data-bubble-key")) return { height } as DOMRect;
    if (this.parentElement?.hasAttribute("data-test-scroller"))
      return { top: -this.parentElement.scrollTop } as DOMRect;
    return originalRect.call(this);
  });
}

function ScrollProvider({ el, children }: { el: HTMLElement | null; children: ReactNode }) {
  const scroll = useMemo(() => ({ el, follow }), [el]);
  return (
    <TranscriptScrollContext.Provider value={scroll}>{children}</TranscriptScrollContext.Provider>
  );
}

function transcript(
  scrollEl: HTMLElement | null,
  conversationId: string,
  items: Bubble[],
  messageId?: string,
  onGeometryChange: (geometry: TranscriptGeometry) => void = vi.fn(),
) {
  return (
    <ScrollProvider el={scrollEl}>
      <VirtualBubbleList
        bubbles={items}
        scrollEl={scrollEl}
        lastAssistantIndex={-1}
        showsWorking={false}
        sessionIdle
        conversationId={conversationId}
        hasTasks={false}
        loadingMoreHistory={false}
        disableVirtualization={false}
        messageId={messageId}
        onGeometryChange={onGeometryChange}
      />
    </ScrollProvider>
  );
}

function recordMounts(scrollEl: HTMLElement) {
  const keys: string[] = [];
  const record = (records: MutationRecord[]) => {
    for (const mutation of records) {
      for (const node of mutation.addedNodes) {
        if (!(node instanceof HTMLElement)) continue;
        for (const element of [node, ...node.querySelectorAll<HTMLElement>("[data-bubble-key]")]) {
          if (element.dataset.bubbleKey) keys.push(element.dataset.bubbleKey);
        }
      }
    }
  };
  const observer = new MutationObserver(record);
  observer.observe(scrollEl, { childList: true, subtree: true });
  return () => {
    record(observer.takeRecords());
    observer.disconnect();
    return keys;
  };
}

/**
 * The sizes a browser's ResizeObserver reports for the rows mounted during a
 * reader's scroll: the library measures those only from its observer.
 */
function deliverRowSizes() {
  const virtualizer = virtualizerState.current!;
  act(() => {
    for (const item of virtualizer.getVirtualItems()) virtualizer.resizeItem(item.index, rowHeight);
  });
}

function topVisibleRow(scrollEl: HTMLElement) {
  const rows = [...scrollEl.querySelectorAll<HTMLElement>("[data-bubble-key]")];
  const paddingTop = parseFloat(rows[0]!.parentElement!.style.marginTop);
  const index = rows.findIndex(
    (_, i) => paddingTop + i * (rowHeight + gap) + rowHeight > scrollEl.scrollTop,
  );
  return {
    key: rows[index]!.dataset.bubbleKey,
    offset: paddingTop + index * (rowHeight + gap) - scrollEl.scrollTop,
  };
}

afterEach(() => {
  cleanup();
  document.querySelectorAll("[data-test-scroller]").forEach((element) => element.remove());
  vi.restoreAllMocks();
  vi.useRealTimers();
  useChatStore.setState({ conversationId: null });
  detachFollow?.();
  detachFollow = null;
  follow = new TranscriptFollow();
});

it("mounts the incoming bottom first, and returns to a saved middle anchor", async () => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"] });
  stubRowRects();
  const scrollEl = makeScroller();
  const a = bubbles("switch-a");
  const b = bubbles("switch-b");
  useChatStore.setState({ conversationId: "switch-a" });
  const view = render(transcript(scrollEl, "switch-a", a), { container: scrollEl });
  // Let the initial bottom pin finish, then save a reader's position in A.
  await act(async () => {});
  act(() => vi.advanceTimersByTime(50));
  await act(async () => {});
  act(() => {
    // The reader scrolls up.
    fireEvent.wheel(scrollEl, { deltaY: -100 });
    scrollEl.scrollTop = 50 * (280 + gap);
    fireEvent.scroll(scrollEl);
  });
  await act(async () => {});
  act(() => fireEvent.scroll(scrollEl));
  deliverRowSizes();
  const anchor = topVisibleRow(scrollEl);
  act(() => useChatStore.setState({ conversationId: "switch-b" }));
  let mounts = recordMounts(scrollEl);
  view.rerender(transcript(scrollEl, "switch-b", b));
  await act(async () => {});
  act(() => vi.advanceTimersByTime(50));
  await act(async () => {});
  const bKeys = mounts();
  expect(bKeys.length).toBeGreaterThan(0);
  expect(
    bKeys.every((key) => key.startsWith("user:switch-b-") && Number(key.split("-").at(-1)) > 85),
  ).toBe(true);
  expect(scrollEl.scrollHeight - viewport - scrollEl.scrollTop).toBeLessThanOrEqual(2);
  expect(follow.following).toBe(true);

  act(() => useChatStore.setState({ conversationId: "switch-a" }));
  mounts = recordMounts(scrollEl);
  view.rerender(transcript(scrollEl, "switch-a", a));
  await act(async () => {});
  const aKeys = mounts();
  expect(aKeys.length).toBeGreaterThan(0);
  const anchorIndex = Number(anchor.key!.split("-").at(-1));
  expect(
    aKeys.every(
      (key) =>
        key.startsWith("user:switch-a-") &&
        Math.abs(Number(key.split("-").at(-1)) - anchorIndex) < 15,
    ),
  ).toBe(true);
  expect(topVisibleRow(scrollEl)).toEqual(anchor);

  // A prepend preserves the same row and displacement, even after a restored switch.
  act(() => {
    fireEvent.wheel(scrollEl);
    fireEvent.scroll(scrollEl);
  });
  await act(async () => {});
  const beforePrepend = topVisibleRow(scrollEl);
  const earlier = bubbles("older").slice(0, 3);
  view.rerender(transcript(scrollEl, "switch-a", [...earlier, ...a]));
  await act(async () => {});
  expect(topVisibleRow(scrollEl)).toEqual(beforePrepend);

  // Return before B's restore frames run; neither B's frames nor measurements may pull A away.
  act(() => fireEvent.scroll(scrollEl));
  act(() => useChatStore.setState({ conversationId: "switch-b" }));
  view.rerender(transcript(scrollEl, "switch-b", b));
  act(() => useChatStore.setState({ conversationId: "switch-a" }));
  view.rerender(transcript(scrollEl, "switch-a", [...earlier, ...a]));
  await act(async () => {});
  act(() => vi.advanceTimersByTime(50));
  await act(async () => {});
  expect(topVisibleRow(scrollEl)).toEqual(beforePrepend);
});

it("mounts every row of a conversation that measures shorter than its viewport", async () => {
  const shortRow = 40;
  stubRowRects(shortRow);
  const scrollEl = makeScroller(shortRow);
  const items = bubbles("short").slice(0, 4);
  useChatStore.setState({ conversationId: "short" });
  render(transcript(scrollEl, "short", items), { container: scrollEl });
  await act(async () => {});
  expect(scrollEl.querySelectorAll("[data-bubble-key]")).toHaveLength(items.length);
});

it("ends a mid-history restore when the reader jumps to the latest", async () => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"] });
  stubRowRects();
  const scrollEl = makeScroller();
  const a = bubbles("jump-a");
  const b = bubbles("jump-b");
  useChatStore.setState({ conversationId: "jump-a" });
  const view = render(transcript(scrollEl, "jump-a", a), { container: scrollEl });
  await act(async () => {});
  act(() => vi.advanceTimersByTime(50));
  await act(async () => {});
  act(() => {
    fireEvent.wheel(scrollEl, { deltaY: -100 });
    scrollEl.scrollTop = 50 * (rowHeight + gap);
    fireEvent.scroll(scrollEl);
  });
  await act(async () => {});
  act(() => fireEvent.scroll(scrollEl));
  act(() => useChatStore.setState({ conversationId: "jump-b" }));
  view.rerender(transcript(scrollEl, "jump-b", b));
  await act(async () => {});
  act(() => vi.advanceTimersByTime(50));
  await act(async () => {});
  // Back in A, its saved middle is restored frame by frame; the reader jumps to the end.
  act(() => useChatStore.setState({ conversationId: "jump-a" }));
  view.rerender(transcript(scrollEl, "jump-a", a));
  await act(async () => {});
  expect(follow.following).toBe(false);
  act(() => follow.jumpToLatest());
  act(() => vi.advanceTimersByTime(100));
  await act(async () => {});
  expect(follow.following).toBe(true);
  expect(scrollEl.scrollHeight - viewport - scrollEl.scrollTop).toBeLessThanOrEqual(1);
});

it.each([
  ["stops following", false],
  ["keeps following once the reader has jumped back to the end", true],
])("a history page the reader went up for %s", async (_name, cameBack) => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"] });
  stubRowRects();
  const scrollEl = makeScroller();
  const items = bubbles("late-page");
  useChatStore.setState({ conversationId: "late-page" });
  const view = render(transcript(scrollEl, "late-page", items), { container: scrollEl });
  await act(async () => {});
  act(() => vi.advanceTimersByTime(50));
  await act(async () => {});
  act(() => {
    fireEvent.wheel(scrollEl, { deltaY: -100 });
    scrollEl.scrollTop -= 300;
    fireEvent.scroll(scrollEl);
  });
  await act(async () => {});
  if (cameBack) act(() => follow.jumpToLatest());
  view.rerender(transcript(scrollEl, "late-page", [...bubbles("older").slice(0, 3), ...items]));
  await act(async () => {});
  act(() => vi.advanceTimersByTime(50));
  await act(async () => {});
  expect(follow.following).toBe(cameBack);
  if (cameBack)
    expect(scrollEl.scrollHeight - viewport - scrollEl.scrollTop).toBeLessThanOrEqual(1);
});

it("mounts the bottom when a scroll element attaches after an empty initial render", () => {
  stubRowRects();
  const scrollEl = makeScroller();
  const items = bubbles("cold");
  useChatStore.setState({ conversationId: "cold" });
  const view = render(<StrictMode>{transcript(null, "cold", items)}</StrictMode>, {
    container: scrollEl,
  });
  expect(scrollEl.querySelector("[data-bubble-key]")).toBeNull();
  const mounts = recordMounts(scrollEl);
  view.rerender(<StrictMode>{transcript(scrollEl, "cold", items)}</StrictMode>);
  const keys = mounts();
  expect(keys.length).toBeGreaterThan(0);
  expect(keys.every((key) => Number(key.split("-").at(-1)) > 85)).toBe(true);
});

it("waits for rows before restoring an initially empty conversation", async () => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"] });
  stubRowRects();
  const scrollEl = makeScroller();
  useChatStore.setState({ conversationId: "hydrating" });
  const view = render(transcript(scrollEl, "hydrating", []), { container: scrollEl });
  const mounts = recordMounts(scrollEl);
  view.rerender(transcript(scrollEl, "hydrating", bubbles("hydrating")));
  await act(async () => {});
  act(() => vi.advanceTimersByTime(50));
  await act(async () => {});
  const keys = mounts();
  expect(keys.length).toBeGreaterThan(0);
  expect(keys.every((key) => Number(key.split("-").at(-1)) > 85)).toBe(true);
  // Only two rows mount past the viewport.
  expect(new Set(keys).size).toBeLessThanOrEqual(Math.ceil(viewport / (rowHeight + gap)) + 2);
  expect(keys).toContain("user:hydrating-99");
  expect(scrollEl.scrollHeight - viewport - scrollEl.scrollTop).toBeLessThanOrEqual(2);

  act(() => {
    // The reader scrolls up.
    fireEvent.wheel(scrollEl, { deltaY: -100 });
    scrollEl.scrollTop = 50 * (280 + gap);
    fireEvent.scroll(scrollEl);
  });
  await act(async () => {});
  act(() => fireEvent.scroll(scrollEl));
  deliverRowSizes();
  const anchor = topVisibleRow(scrollEl);
  act(() => useChatStore.setState({ conversationId: "hydrating-away" }));
  view.rerender(transcript(scrollEl, "hydrating-away", bubbles("hydrating-away")));
  act(() => useChatStore.setState({ conversationId: "hydrating" }));
  view.rerender(transcript(scrollEl, "hydrating", []));
  await act(async () => {});
  act(() => vi.advanceTimersByTime(100));
  act(() => fireEvent.scroll(scrollEl));
  view.rerender(transcript(scrollEl, "hydrating", bubbles("hydrating")));
  await act(async () => {});
  act(() => vi.advanceTimersByTime(50));
  await act(async () => {});
  expect(topVisibleRow(scrollEl)).toEqual(anchor);
});

it("follows the end while a deep-link target is not loaded", async () => {
  stubRowRects();
  const scrollEl = makeScroller();
  useChatStore.setState({ conversationId: "missing-link-a" });
  const view = render(transcript(scrollEl, "missing-link-a", bubbles("missing-link-a")), {
    container: scrollEl,
  });
  act(() => follow.detach());
  act(() => useChatStore.setState({ conversationId: "missing-link-b" }));
  const mounts = recordMounts(scrollEl);
  view.rerender(transcript(scrollEl, "missing-link-b", bubbles("missing-link-b"), "not-loaded"));
  await act(async () => {});
  const keys = mounts();
  expect(keys.length).toBeGreaterThan(0);
  expect(keys.every((key) => Number(key.split("-").at(-1)) > 85)).toBe(true);
  expect(follow.following).toBe(true);
  expect(scrollEl.scrollHeight - viewport - scrollEl.scrollTop).toBeLessThanOrEqual(2);
});

it("does not replay an outgoing message jump in the incoming conversation", async () => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"] });
  stubRowRects();
  const scrollEl = makeScroller();
  const onGeometryChange = vi.fn<(geometry: TranscriptGeometry) => void>();
  useChatStore.setState({ conversationId: "jump-a" });
  const view = render(
    transcript(scrollEl, "jump-a", bubbles("jump-a").slice(0, 55), undefined, onGeometryChange),
    { container: scrollEl },
  );
  await act(async () => {});
  act(() => vi.advanceTimersByTime(50));
  await act(async () => {});
  act(() => {
    expect(onGeometryChange.mock.lastCall![0].scrollToItem("jump-a-50")).toBe(true);
  });
  expect(vi.getTimerCount()).toBeGreaterThan(0);
  act(() => useChatStore.setState({ conversationId: "jump-b" }));
  const mounts = recordMounts(scrollEl);
  const scroll = vi.spyOn(scrollEl, "scrollTo");
  view.rerender(transcript(scrollEl, "jump-b", bubbles("jump-b"), undefined, onGeometryChange));
  await act(async () => {});
  act(() => vi.advanceTimersByTime(200));
  await act(async () => {});
  const keys = mounts();
  const writtenOffsets = scroll.mock.calls.map(([value]) => {
    const options = value as number | ScrollToOptions;
    return typeof options === "number" ? options : options.top;
  });
  expect(
    writtenOffsets.every(
      (offset) => offset !== undefined && offset > scrollEl.scrollHeight - 2 * viewport,
    ),
  ).toBe(true);
  expect(keys.length).toBeGreaterThan(0);
  expect(keys.every((key) => Number(key.split("-").at(-1)) > 85)).toBe(true);
  expect(scrollEl.scrollHeight - viewport - scrollEl.scrollTop).toBeLessThanOrEqual(2);
});

it("applies a virtualizer measurement correction as one exact write", async () => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"] });
  stubRowRects();
  const scrollEl = makeScroller();
  useChatStore.setState({ conversationId: "measurement" });
  render(transcript(scrollEl, "measurement", bubbles("measurement")), {
    container: scrollEl,
  });
  await act(async () => {});
  act(() => vi.advanceTimersByTime(50));
  await act(async () => {});
  act(() => {
    fireEvent.wheel(scrollEl, { deltaY: -100 });
    scrollEl.scrollTop -= 100;
    fireEvent.scroll(scrollEl);
  });
  await act(async () => {});
  const row = scrollEl.querySelector<HTMLElement>("[data-bubble-key]")!;
  const virtualizer = virtualizerState.current!;
  virtualizer.scrollOffset = scrollEl.scrollTop;
  virtualizer.scrollDirection = "forward";
  const write = vi.spyOn(scrollEl, "scrollTo");
  const before = scrollEl.scrollTop;
  await act(async () => {
    virtualizer.resizeItem(Number(row.dataset.index), 100);
  });
  // A 140px row remeasured at 100px shifts everything below it by 40px; the
  // correction is exactly that, not a nudge of any other size.
  expect(write.mock.calls.map(([options]) => (options as ScrollToOptions).top)).toEqual([
    before - 40,
  ]);
  expect(scrollEl.scrollTop).toBe(before - 40);
});

it("mounts a loaded deep-link target on the first switch commit", async () => {
  stubRowRects();
  const scrollEl = makeScroller();
  useChatStore.setState({ conversationId: "link-a" });
  const view = render(
    <StrictMode>{transcript(scrollEl, "link-a", bubbles("link-a"))}</StrictMode>,
    { container: scrollEl },
  );
  act(() => useChatStore.setState({ conversationId: "link-b" }));
  const mounts = recordMounts(scrollEl);
  view.rerender(
    <StrictMode>{transcript(scrollEl, "link-b", bubbles("link-b"), "link-b-50")}</StrictMode>,
  );
  await act(async () => {});
  const keys = mounts();
  expect(keys).toContain("user:link-b-50");
  expect(keys.every((key) => Math.abs(Number(key.split("-").at(-1)) - 50) < 15)).toBe(true);
  expect(follow.following).toBe(false);
  expect(scrollEl.scrollTop).toBeGreaterThan(10_000);
});
