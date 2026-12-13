import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { StrictMode } from "react";
import type * as StickToBottomModule from "use-stick-to-bottom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type * as ChatBubblePartsModule from "./chatBubbleParts";
import { readerScrollTop } from "./chatBubbleParts";
import type * as ReactVirtualModule from "@tanstack/react-virtual";
import type { Bubble } from "@/lib/renderItems";
import { useChatStore } from "@/store/chatStore";
import { type TranscriptGeometry, VirtualBubbleList } from "./Transcript";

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

const lock = {
  state: { isAtBottom: true, escapedFromLock: false, scrollTop: 0 },
  stopScroll: vi.fn(),
  scrollToBottom: vi.fn(),
};
vi.mock("use-stick-to-bottom", async (importOriginal) => ({
  ...(await importOriginal<typeof StickToBottomModule>()),
  useStickToBottomContext: () => lock,
}));

const viewport = 500;
const rowHeight = 140;
const gap = 16;
const bubbles = (session: string) =>
  Array.from({ length: 100 }, (_, index): Bubble => ({
    kind: "user",
    itemId: `${session}-${index}`,
    content: [{ type: "input_text", text: `${session} message ${index}` }],
  }));

function makeScroller() {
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
        const count = wrapper.querySelectorAll("[data-bubble-key]").length;
        return Math.max(
          viewport,
          parseFloat(wrapper.style.paddingTop) +
            parseFloat(wrapper.style.paddingBottom) +
            count * rowHeight +
            Math.max(0, count - 1) * gap,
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
  Object.defineProperty(lock.state, "scrollTop", {
    configurable: true,
    get: () => scrollEl.scrollTop,
    set: (value: number) => {
      scrollEl.scrollTop = value;
    },
  });
  scrollEl.getBoundingClientRect = () => ({ top: 0, height: viewport, width: 800 }) as DOMRect;
  scrollEl.scrollTo = (options) => {
    if (typeof options === "object" && options.top !== undefined) scrollEl.scrollTop = options.top;
  };
  return scrollEl;
}

function stubRowRects() {
  const originalRect = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.hasAttribute("data-bubble-key")) return { height: rowHeight } as DOMRect;
    if (this.parentElement?.hasAttribute("data-test-scroller"))
      return { top: -this.parentElement.scrollTop } as DOMRect;
    return originalRect.call(this);
  });
}

function transcript(
  scrollEl: HTMLElement | null,
  conversationId: string,
  items: Bubble[],
  messageId?: string,
  onGeometryChange: (geometry: TranscriptGeometry) => void = vi.fn(),
) {
  return (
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

function topVisibleRow(scrollEl: HTMLElement) {
  const rows = [...scrollEl.querySelectorAll<HTMLElement>("[data-bubble-key]")];
  const paddingTop = parseFloat(rows[0]!.parentElement!.style.paddingTop);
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
  lock.state = { isAtBottom: true, escapedFromLock: false, scrollTop: 0 };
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
    scrollEl.scrollTop = 50 * (280 + gap);
    fireEvent.scroll(scrollEl);
  });
  await act(async () => {});
  act(() => fireEvent.scroll(scrollEl));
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
  expect(lock.state.isAtBottom).toBe(true);
  expect(lock.state.escapedFromLock).toBe(false);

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
  expect(scrollEl.scrollHeight - viewport - scrollEl.scrollTop).toBeLessThanOrEqual(2);

  act(() => {
    scrollEl.scrollTop = 50 * (280 + gap);
    fireEvent.scroll(scrollEl);
  });
  await act(async () => {});
  act(() => fireEvent.scroll(scrollEl));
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

it("keeps bottom lock while a deep-link target is not loaded", async () => {
  stubRowRects();
  const scrollEl = makeScroller();
  useChatStore.setState({ conversationId: "missing-link-a" });
  const view = render(transcript(scrollEl, "missing-link-a", bubbles("missing-link-a")), {
    container: scrollEl,
  });
  lock.state.isAtBottom = false;
  lock.state.escapedFromLock = true;
  act(() => useChatStore.setState({ conversationId: "missing-link-b" }));
  const mounts = recordMounts(scrollEl);
  view.rerender(transcript(scrollEl, "missing-link-b", bubbles("missing-link-b"), "not-loaded"));
  await act(async () => {});
  const keys = mounts();
  expect(keys.length).toBeGreaterThan(0);
  expect(keys.every((key) => Number(key.split("-").at(-1)) > 85)).toBe(true);
  expect(lock.state.isAtBottom).toBe(true);
  expect(lock.state.escapedFromLock).toBe(false);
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

it("tells the bottom lock about virtualizer measurement corrections", async () => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"] });
  stubRowRects();
  const scrollEl = makeScroller();
  const rawScroll = vi.spyOn(scrollEl, "scrollTo");
  const writes: number[] = [];
  Object.defineProperty(lock.state, "scrollTop", {
    configurable: true,
    get: () => scrollEl.scrollTop,
    set: (value: number) => {
      writes.push(value);
      scrollEl.scrollTop = value;
    },
  });
  useChatStore.setState({ conversationId: "measurement-lock" });
  render(transcript(scrollEl, "measurement-lock", bubbles("measurement-lock")), {
    container: scrollEl,
  });
  await act(async () => {});
  act(() => vi.advanceTimersByTime(50));
  await act(async () => {});
  act(() => {
    scrollEl.scrollTop -= 100;
    fireEvent.scroll(scrollEl);
    scrollEl.scrollTop += 100;
    fireEvent.scroll(scrollEl);
  });
  await act(async () => {});
  const row = scrollEl.querySelector<HTMLElement>("[data-bubble-key]")!;
  const virtualizer = virtualizerState.current!;
  virtualizer.scrollOffset = scrollEl.scrollTop;
  virtualizer.scrollDirection = "forward";
  rawScroll.mockClear();
  writes.length = 0;
  const before = scrollEl.scrollTop;
  await act(async () => {
    virtualizer.resizeItem(Number(row.dataset.index), 100);
  });
  expect(rawScroll).not.toHaveBeenCalled();
  // A 140px row remeasured at 100px shifts everything below it by 40px; the
  // lock's write must be exactly that correction, not a nudge of any other size.
  expect(writes).toEqual([before - 40]);
});

it("repins a transient clamp from a code block replacement only while following", async () => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"] });
  stubRowRects();
  const scrollEl = makeScroller();
  useChatStore.setState({ conversationId: "code-replacement" });
  render(transcript(scrollEl, "code-replacement", bubbles("code-replacement")), {
    container: scrollEl,
  });
  await act(async () => {});
  act(() => vi.advanceTimersByTime(50));
  await act(async () => {});

  const block = document.createElement("div");
  block.dataset.streamdown = "code-block";
  const placeholder = document.createElement("div");
  block.append(placeholder);
  await act(async () => {
    scrollEl
      .querySelectorAll("[data-bubble-key]")
      .item(scrollEl.querySelectorAll("[data-bubble-key]").length - 1)
      .append(block);
  });
  act(() => {
    scrollEl.scrollTop = scrollEl.scrollHeight - viewport - 1;
    fireEvent.scroll(scrollEl);
  });
  await act(async () => {});
  const bottom = scrollEl.scrollHeight - viewport - 1;
  act(() => {
    scrollEl.scrollTop = bottom;
    fireEvent.scroll(scrollEl);
  });
  expect(scrollEl.scrollTop).toBe(bottom);

  await act(async () => {
    placeholder.remove();
    // Simulate the browser clamping during a transient shrink before the replacement mounts.
    scrollEl.scrollTop = bottom - 3;
    block.append(document.createElement("div"));
  });
  expect(scrollEl.scrollTop).toBe(bottom);

  act(() => {
    scrollEl.scrollTop = bottom - 100;
    fireEvent.scroll(scrollEl);
  });
  await act(async () => {
    block.replaceChildren(document.createElement("div"));
  });
  expect(scrollEl.scrollTop).toBe(bottom - 100);

  act(() => {
    scrollEl.scrollTop = bottom;
    fireEvent.scroll(scrollEl);
  });
  lock.state.isAtBottom = false;
  lock.state.escapedFromLock = true;
  await act(async () => {
    block.replaceChildren(document.createElement("div"));
    scrollEl.scrollTop = bottom - 100;
  });
  expect(scrollEl.scrollTop).toBe(bottom - 100);

  // A replacement that changes the final bottom must not repin: the reader
  // keeps the clamped position instead of one measured against the old height.
  act(() => {
    lock.state.isAtBottom = true;
    lock.state.escapedFromLock = false;
    scrollEl.scrollTop = bottom;
    fireEvent.scroll(scrollEl);
  });
  await act(async () => {
    block.firstChild!.remove();
    // Simulate the browser clamping during a transient shrink before the replacement mounts.
    scrollEl.scrollTop = bottom - 3;
    // Grow the sizer so the replacement's final bottom differs from the saved one.
    const wrapper = scrollEl.firstElementChild as HTMLElement;
    wrapper.style.paddingBottom = `${parseFloat(wrapper.style.paddingBottom) + 120}px`;
    block.append(document.createElement("div"));
  });
  expect(scrollEl.scrollTop).toBe(bottom - 3);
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
  expect(lock.state.escapedFromLock).toBe(true);
  expect(scrollEl.scrollTop).toBeGreaterThan(10_000);
});

describe("holding the reader's place with the real virtualizer", () => {
  // Rows of varied heights, as in a real transcript. The layout below is the
  // browser's: rows sit in flow under the list's padding, at their own heights,
  // whatever the virtualizer estimated for them.
  const heights = new Map<string, number>();
  const heightOf = (key: string) => {
    let height = heights.get(key);
    if (height === undefined) {
      let hash = 0;
      for (const char of key) hash = (hash * 31 + char.charCodeAt(0)) % 9973;
      height = 60 + (hash % 700);
      heights.set(key, height);
    }
    return height;
  };

  function layoutScroller() {
    const scrollEl = document.createElement("div");
    scrollEl.dataset.testScroller = "";
    document.body.append(scrollEl);
    let top = 0;
    const wrapper = () => scrollEl.firstElementChild as HTMLElement | null;
    const margin = () => parseFloat(wrapper()?.style.marginTop || "0");
    const rows = () => [...scrollEl.querySelectorAll<HTMLElement>("[data-bubble-key]")];
    const contentHeight = () => {
      const list = wrapper();
      if (!list) return viewport;
      const mounted = rows();
      return (
        margin() +
        parseFloat(list.style.paddingTop || "0") +
        parseFloat(list.style.paddingBottom || "0") +
        mounted.reduce((sum, row) => sum + heightOf(row.dataset.bubbleKey!), 0) +
        Math.max(0, mounted.length - 1) * gap
      );
    };
    const writes: number[] = [];
    Object.defineProperties(scrollEl, {
      clientHeight: { value: viewport },
      offsetHeight: { value: viewport },
      offsetWidth: { value: 800 },
      scrollHeight: { get: () => Math.max(viewport, contentHeight()) },
      scrollTop: {
        // The browser clamps the offset when the content shrinks under it.
        get: () => (top = Math.max(0, Math.min(top, scrollEl.scrollHeight - viewport))),
        set: (value: number) => {
          writes.push(value);
          top = Math.max(0, Math.min(value, scrollEl.scrollHeight - viewport));
        },
      },
    });
    Object.defineProperty(lock.state, "scrollTop", {
      configurable: true,
      get: () => scrollEl.scrollTop,
      set: (value: number) => {
        scrollEl.scrollTop = value;
      },
    });
    scrollEl.getBoundingClientRect = () => ({ top: 0, height: viewport, width: 800 }) as DOMRect;
    scrollEl.scrollTo = (options) => {
      if (typeof options === "object" && options.top !== undefined)
        scrollEl.scrollTop = options.top;
    };
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.dataset.bubbleKey) return { height: heightOf(this.dataset.bubbleKey) } as DOMRect;
      if (this === wrapper()) return { top: margin() - top } as DOMRect;
      return { top: 0, height: 0, width: 0 } as DOMRect;
    });
    /** Each mounted row's top in the scroller's content, as the browser lays it out. */
    const rowTops = () => {
      const list = wrapper()!;
      let y = margin() + parseFloat(list.style.paddingTop || "0");
      return new Map(
        rows().map((row) => {
          const rowTop = y;
          y += heightOf(row.dataset.bubbleKey!) + gap;
          return [row.dataset.bubbleKey!, rowTop] as const;
        }),
      );
    };
    /** The content under a viewport position: a row and how far into it. */
    const contentAt = (viewportY: number) => {
      const y = top + viewportY;
      for (const [key, rowTop] of rowTops()) {
        if (y >= rowTop && y < rowTop + heightOf(key)) return { key, into: y - rowTop };
      }
      throw new Error(`no row under viewport y ${viewportY}`);
    };
    /** Where that content now sits in the viewport. */
    const viewportYOf = (point: { key: string; into: number }) => {
      const rowTop = rowTops().get(point.key);
      if (rowTop === undefined) throw new Error(`${point.key} is not mounted`);
      return rowTop + point.into - top;
    };
    return { scrollEl, writes, contentAt, viewportYOf, rowTops };
  }

  /** A transcript of user turns and multi-item assistant replies. */
  function conversation(prefix: string, turns: number): Bubble[] {
    return Array.from({ length: turns }, (_, turn): Bubble[] => [
      {
        kind: "user",
        itemId: `${prefix}-u${turn}`,
        content: [{ type: "input_text", text: `question ${turn}` }],
      },
      {
        kind: "assistant",
        responseId: `${prefix}-r${turn}`,
        stableId: `${prefix}-a${turn}`,
        lifecycle: "completed",
        error: null,
        items: [{ kind: "text", itemId: `${prefix}-a${turn}`, text: "answer", final: true }],
      },
    ]).flat();
  }

  const bubbleKeyOf = (item: Bubble) =>
    item.kind === "user"
      ? `user:${item.itemId}`
      : `assistant:${(item as { stableId: string }).stableId}`;

  async function settle() {
    await act(async () => {});
    act(() => vi.advanceTimersByTime(50));
    await act(async () => {});
  }

  async function openScrolledTo(items: Bubble[], scrollTop: number) {
    vi.useFakeTimers({
      toFake: [
        "requestAnimationFrame",
        "cancelAnimationFrame",
        "performance",
        "setTimeout",
        "clearTimeout",
      ],
    });
    const layout = layoutScroller();
    useChatStore.setState({ conversationId: "held" });
    const view = render(transcript(layout.scrollEl, "held", items), {
      container: layout.scrollEl,
    });
    await settle();
    act(() => {
      fireEvent.wheel(layout.scrollEl, { deltaY: -100 });
      layout.scrollEl.scrollTop = scrollTop;
      fireEvent.scroll(layout.scrollEl);
    });
    await settle();
    act(() => fireEvent.scroll(layout.scrollEl));
    await settle();
    return { ...layout, view };
  }

  afterEach(() => heights.clear());

  it.each([8, 20, 100])(
    "keeps the content in view still when a page of %i rows lands above it",
    async (pageRows) => {
      const loaded = conversation("now", 30);
      const reader = await openScrolledTo(loaded, 900);
      const point = reader.contentAt(viewport / 2);
      // The page continues the top turn: its assistant reply is renamed (keyed
      // by its first item) and grows at its top by the earlier items.
      const top = loaded[1] as Extract<Bubble, { kind: "assistant" }>;
      const renamed: Bubble = {
        ...top,
        stableId: "older-a-first",
        items: [
          { kind: "text", itemId: "older-a-first", text: "earlier", final: true },
          ...top.items,
        ],
      };
      heights.set(`assistant:${top.stableId}`, heightOf(`assistant:${top.stableId}`) + 240);
      const page = conversation("older", Math.ceil(pageRows / 2)).slice(0, pageRows);
      reader.view.rerender(
        transcript(reader.scrollEl, "held", [...page, loaded[0]!, renamed, ...loaded.slice(2)]),
      );
      await settle();
      expect(Math.abs(reader.viewportYOf(point) - viewport / 2)).toBeLessThanOrEqual(1);
      // Rows the page brought in are measured from the real layout, not estimates.
      act(() => fireEvent.scroll(reader.scrollEl));
      await settle();
      expect(Math.abs(reader.viewportYOf(point) - viewport / 2)).toBeLessThanOrEqual(1);
    },
  );

  it("keeps the content in view still when a row above it grows by 3,000px", async () => {
    // Short rows, so the reader's row leaves the window the virtualizer renders next.
    const items = conversation("tall", 40);
    for (const item of items) heights.set(bubbleKeyOf(item), 150);
    const reader = await openScrolledTo(items, 4_000);
    const point = reader.contentAt(viewport / 2);
    // The topmost mounted row: after it grows, the overscan below it no longer reaches the reader.
    const above = [...reader.rowTops()][0]!;
    expect(above[1] + 150).toBeLessThan(reader.scrollEl.scrollTop);
    const virtualizer = virtualizerState.current!;
    const row = reader.scrollEl.querySelector<HTMLElement>(`[data-bubble-key="${above[0]}"]`)!;
    heights.set(above[0], heightOf(above[0]) + 3_000);
    await act(async () => {
      virtualizer.resizeItem(Number(row.dataset.index), heightOf(above[0]));
    });
    await settle();
    expect(Math.abs(reader.viewportYOf(point) - viewport / 2)).toBeLessThanOrEqual(1);
  });

  it("keeps the content in view still when a page lands as a row above re-measures", async () => {
    const loaded = conversation("both", 30);
    const reader = await openScrolledTo(loaded, 2_400);
    const point = reader.contentAt(viewport / 2);
    const above = [...reader.rowTops()].findLast(
      ([, rowTop]) => rowTop + 10 < reader.scrollEl.scrollTop,
    )!;
    heights.set(above[0], heightOf(above[0]) + 700);
    const virtualizer = virtualizerState.current!;
    await act(async () => {
      reader.view.rerender(
        transcript(reader.scrollEl, "held", [...conversation("older", 10), ...loaded]),
      );
      const row = reader.scrollEl.querySelector<HTMLElement>(`[data-bubble-key="${above[0]}"]`)!;
      virtualizer.resizeItem(Number(row.dataset.index), heightOf(above[0]));
    });
    await settle();
    expect(Math.abs(reader.viewportYOf(point) - viewport / 2)).toBeLessThanOrEqual(1);
  });

  it("holds with a margin during a touch scroll and folds it into scrollTop once it settles", async () => {
    const reader = await openScrolledTo(conversation("touch", 40), 9_000);
    const point = reader.contentAt(viewport / 2);
    const above = [...reader.rowTops()].findLast(
      ([, rowTop]) => rowTop + 10 < reader.scrollEl.scrollTop,
    )!;
    const virtualizer = virtualizerState.current!;
    const row = reader.scrollEl.querySelector<HTMLElement>(`[data-bubble-key="${above[0]}"]`)!;
    act(() => {
      fireEvent.touchStart(reader.scrollEl, { touches: [{ clientY: 300 }] });
    });
    reader.writes.length = 0;
    heights.set(above[0], heightOf(above[0]) + 500);
    await act(async () => {
      virtualizer.resizeItem(Number(row.dataset.index), heightOf(above[0]));
    });
    await act(async () => {});
    // A scrollTop write would stop the fling: nothing writes it while the finger is down.
    expect(reader.writes).toEqual([]);
    expect(Math.abs(reader.viewportYOf(point) - viewport / 2)).toBeLessThanOrEqual(1);
    act(() => {
      fireEvent.scroll(reader.scrollEl);
      fireEvent.touchEnd(reader.scrollEl, { touches: [] });
    });
    // Momentum: scroll events keep coming for a while after the finger lifts.
    act(() => vi.advanceTimersByTime(60));
    act(() => fireEvent.scroll(reader.scrollEl));
    act(() => vi.advanceTimersByTime(60));
    expect(reader.writes).toEqual([]);
    act(() => vi.advanceTimersByTime(100));
    // Settled: the margin is folded into scrollTop in one step, and the content stays put.
    expect(reader.writes).toHaveLength(1);
    expect((reader.scrollEl.firstElementChild as HTMLElement).style.marginTop).toBe("");
    expect(Math.abs(reader.viewportYOf(point) - viewport / 2)).toBeLessThanOrEqual(1);
  });
  /** A touch down on the pane, and a row wholly above the viewport shrinking by `shrink`. */
  async function shrinkAboveDuringTouch(
    reader: Awaited<ReturnType<typeof openScrolledTo>>,
    shrink: number,
  ) {
    const above = [...reader.rowTops()].findLast(
      ([key, rowTop]) =>
        rowTop + heightOf(key) < reader.scrollEl.scrollTop && heightOf(key) > shrink + 20,
    )!;
    const virtualizer = virtualizerState.current!;
    const row = reader.scrollEl.querySelector<HTMLElement>(`[data-bubble-key="${above[0]}"]`)!;
    act(() => {
      fireEvent.touchStart(reader.scrollEl, { touches: [{ clientY: 300 }] });
    });
    heights.set(above[0], heightOf(above[0]) - shrink);
    await act(async () => {
      virtualizer.resizeItem(Number(row.dataset.index), heightOf(above[0]));
    });
    await act(async () => {});
  }

  /** A touch down on the pane, and a row wholly above the viewport growing by `growth`. */
  async function growAboveDuringTouch(
    reader: Awaited<ReturnType<typeof openScrolledTo>>,
    growth: number,
    touchTarget: Element = reader.scrollEl,
  ) {
    const above = [...reader.rowTops()].findLast(
      ([key, rowTop]) => rowTop + heightOf(key) < reader.scrollEl.scrollTop,
    )!;
    const virtualizer = virtualizerState.current!;
    const row = reader.scrollEl.querySelector<HTMLElement>(`[data-bubble-key="${above[0]}"]`)!;
    act(() => {
      fireEvent.touchStart(touchTarget, { touches: [{ clientY: 300 }] });
    });
    heights.set(above[0], heightOf(above[0]) + growth);
    await act(async () => {
      virtualizer.resizeItem(Number(row.dataset.index), heightOf(above[0]));
    });
    await act(async () => {});
  }
  const listMargin = (reader: Awaited<ReturnType<typeof openScrolledTo>>) =>
    (reader.scrollEl.firstElementChild as HTMLElement).style.marginTop;

  it("ends a touch whose target left the page before the finger lifted", async () => {
    const reader = await openScrolledTo(conversation("detached", 40), 9_000);
    const point = reader.contentAt(viewport / 2);
    // The finger rests on a node that a streaming update then replaces.
    const target = document.createElement("span");
    reader.scrollEl.querySelector("[data-bubble-key]")!.append(target);
    await growAboveDuringTouch(reader, 500, target);
    expect(listMargin(reader)).toBe("-500px");
    target.remove();
    // A detached node's touchend never reaches the document.
    act(() => {
      fireEvent.touchEnd(target, { touches: [] });
    });
    act(() => vi.advanceTimersByTime(300));
    await settle();
    expect(listMargin(reader)).toBe("");
    expect(Math.abs(reader.viewportYOf(point) - viewport / 2)).toBeLessThanOrEqual(1);
  });

  it("ends a two-finger touch whose first finger lifts last from a node the page removed", async () => {
    const reader = await openScrolledTo(conversation("two-finger", 40), 9_000);
    const point = reader.contentAt(viewport / 2);
    const target = document.createElement("span");
    reader.scrollEl.querySelector("[data-bubble-key]")!.append(target);
    await growAboveDuringTouch(reader, 500, target);
    // A second finger lands, the first one's node is replaced, the second lifts first.
    act(() => {
      fireEvent.touchStart(reader.scrollEl, { touches: [{ clientY: 300 }, { clientY: 350 }] });
    });
    target.remove();
    act(() => {
      fireEvent.touchEnd(reader.scrollEl, { touches: [{ clientY: 300 }] });
      fireEvent.touchEnd(target, { touches: [] });
    });
    act(() => vi.advanceTimersByTime(300));
    await settle();
    expect(listMargin(reader)).toBe("");
    expect(Math.abs(reader.viewportYOf(point) - viewport / 2)).toBeLessThanOrEqual(1);
  });

  it("waits for a fling whose first scroll event comes after the finger lifts", async () => {
    const reader = await openScrolledTo(conversation("late", 40), 9_000);
    const point = reader.contentAt(viewport / 2);
    await growAboveDuringTouch(reader, 500);
    // The finger rested before lifting, and the fling's first scroll is late (rows mounting).
    act(() => vi.advanceTimersByTime(500));
    reader.writes.length = 0;
    act(() => {
      fireEvent.touchEnd(reader.scrollEl, { touches: [] });
    });
    act(() => vi.advanceTimersByTime(30));
    act(() => fireEvent.scroll(reader.scrollEl));
    act(() => vi.advanceTimersByTime(60));
    expect(reader.writes).toEqual([]);
    act(() => vi.advanceTimersByTime(200));
    expect(reader.writes).toHaveLength(1);
    expect(listMargin(reader)).toBe("");
    expect(Math.abs(reader.viewportYOf(point) - viewport / 2)).toBeLessThanOrEqual(1);
  });

  it("keeps the margin when a scroll event queued behind a long task follows the settle timer", async () => {
    const reader = await openScrolledTo(conversation("long-task", 40), 9_000);
    await growAboveDuringTouch(reader, 500);
    reader.writes.length = 0;
    act(() => {
      fireEvent.scroll(reader.scrollEl);
      fireEvent.touchEnd(reader.scrollEl, { touches: [] });
    });
    // The settle timer runs out, but the fling's next scroll event is already queued.
    act(() => vi.advanceTimersByTime(100));
    act(() => fireEvent.scroll(reader.scrollEl));
    act(() => vi.advanceTimersByTime(20));
    expect(reader.writes).toEqual([]);
    expect(listMargin(reader)).toBe("-500px");
    act(() => vi.advanceTimersByTime(200));
    expect(reader.writes).toHaveLength(1);
    expect(listMargin(reader)).toBe("");
  });

  it("folds a margin that hides rows above the top before the reader can reach it", async () => {
    const items = conversation("false-top", 40);
    for (const item of items) heights.set(bubbleKeyOf(item), 300);
    const reader = await openScrolledTo(items, 1_000);
    await growAboveDuringTouch(reader, 400);
    // More than a viewport from the top, the margin holds the fling.
    expect(listMargin(reader)).toBe("-400px");
    // The history loader measures the distance to the top past the margin.
    expect(readerScrollTop(reader.scrollEl)).toBe(reader.scrollEl.scrollTop + 400);
    // The fling carries the pane within a viewport of the top.
    reader.scrollEl.scrollTop = 450;
    const point = reader.contentAt(viewport / 2);
    act(() => fireEvent.scroll(reader.scrollEl));
    expect(listMargin(reader)).toBe("");
    expect(Math.abs(reader.viewportYOf(point) - viewport / 2)).toBeLessThanOrEqual(1);
    expect(readerScrollTop(reader.scrollEl)).toBe(reader.scrollEl.scrollTop);
  });

  it("folds a margin from rows growing above a reader already near the top", async () => {
    const items = conversation("near-top", 40);
    for (const item of items) heights.set(bubbleKeyOf(item), 300);
    const reader = await openScrolledTo(items, 400);
    const point = reader.contentAt(viewport / 2);
    await growAboveDuringTouch(reader, 400);
    expect(listMargin(reader)).toBe("");
    expect(Math.abs(reader.viewportYOf(point) - viewport / 2)).toBeLessThanOrEqual(1);
  });

  it("folds a touch margin before the blank it leaves above the first row can show", async () => {
    const items = conversation("blank", 40);
    for (const item of items) heights.set(bubbleKeyOf(item), 300);
    const reader = await openScrolledTo(items, 500);
    const point = reader.contentAt(viewport / 2);
    await shrinkAboveDuringTouch(reader, 200);
    // Near the top a margin would be blank space the reader is flinging into.
    expect((reader.scrollEl.firstElementChild as HTMLElement).style.marginTop).toBe("");
    expect(Math.abs(reader.viewportYOf(point) - viewport / 2)).toBeLessThanOrEqual(1);
  });

  it.each([
    [300, 250],
    [1_200, 800],
  ])(
    "folds a touch margin near the bottom where dropping it clamps scrollTop (%ipx rows, %ipx shrink)",
    async (rowHeight, shrink) => {
      const items = conversation("end", 40);
      for (const item of items) heights.set(bubbleKeyOf(item), rowHeight);
      const reader = await openScrolledTo(items, 20_000);
      // A reader who stopped just short of the end, above the bottom lock's reach.
      act(() => {
        fireEvent.wheel(reader.scrollEl, { deltaY: 100 });
        reader.scrollEl.scrollTop = reader.scrollEl.scrollHeight - viewport - 150;
        fireEvent.scroll(reader.scrollEl);
      });
      await settle();
      const point = reader.contentAt(viewport / 2);
      await shrinkAboveDuringTouch(reader, shrink);
      expect(Math.abs(reader.viewportYOf(point) - viewport / 2)).toBeLessThanOrEqual(1);
      act(() => {
        fireEvent.touchEnd(reader.scrollEl, { touches: [] });
      });
      act(() => vi.advanceTimersByTime(200));
      await settle();
      expect((reader.scrollEl.firstElementChild as HTMLElement).style.marginTop).toBe("");
      expect(Math.abs(reader.viewportYOf(point) - viewport / 2)).toBeLessThanOrEqual(1);
    },
  );
});
