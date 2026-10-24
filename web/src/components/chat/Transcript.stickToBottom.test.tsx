import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { useEffect, useState } from "react";
import { StickToBottom, useStickToBottomContext } from "use-stick-to-bottom";
import { afterEach, expect, it, vi } from "vitest";
import type * as ChatBubblePartsModule from "./chatBubbleParts";
import type * as ReactVirtualModule from "@tanstack/react-virtual";
import type { Bubble } from "@/lib/renderItems";
import { useChatStore } from "@/store/chatStore";
import { VirtualBubbleList } from "./Transcript";

// The transcript inside the real StickToBottom, whose bottom lock reacts to the
// content element's ResizeObserver: the layout below is the browser's, and the
// observers report in creation order, as the browser does.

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

const viewport = 500;
const gap = 16;
const rowHeight = 300;
const heights = new Map<string, number>();
const heightOf = (key: string) => heights.get(key) ?? rowHeight;

interface Observed {
  callback: ResizeObserverCallback;
  targets: Map<Element, number>;
}
const observers: Observed[] = [];
class LayoutResizeObserver {
  private readonly observed: Observed;
  constructor(callback: ResizeObserverCallback) {
    this.observed = { callback, targets: new Map() };
    observers.push(this.observed);
  }
  observe(target: Element) {
    this.observed.targets.set(target, -1);
  }
  unobserve(target: Element) {
    this.observed.targets.delete(target);
  }
  disconnect() {
    this.observed.targets.clear();
  }
}

type Lock = ReturnType<typeof useStickToBottomContext>;
let lock: Lock | null = null;

function layout(scrollEl: HTMLElement) {
  let top = 0;
  // What the library's wheel handler looks for; jsdom computes no overflow of its own.
  scrollEl.style.overflow = "auto";
  const content = () => scrollEl.firstElementChild as HTMLElement;
  const wrapper = () => content().firstElementChild as HTMLElement | null;
  const margin = () => parseFloat(wrapper()?.style.marginTop || "0");
  const rows = () => [...scrollEl.querySelectorAll<HTMLElement>("[data-bubble-key]")];
  const contentHeight = () => {
    const list = wrapper();
    if (!list) return 0;
    const mounted = rows();
    return (
      margin() +
      parseFloat(list.style.paddingTop || "0") +
      parseFloat(list.style.paddingBottom || "0") +
      mounted.reduce((sum, row) => sum + heightOf(row.dataset.bubbleKey!), 0) +
      Math.max(0, mounted.length - 1) * gap
    );
  };
  Object.defineProperties(scrollEl, {
    clientHeight: { value: viewport },
    offsetHeight: { value: viewport },
    offsetWidth: { value: 800 },
    scrollHeight: { get: () => Math.max(viewport, contentHeight()) },
    scrollTop: {
      get: () => (top = Math.max(0, Math.min(top, scrollEl.scrollHeight - viewport))),
      set: (value: number) => {
        top = Math.max(0, Math.min(value, scrollEl.scrollHeight - viewport));
      },
    },
  });
  scrollEl.getBoundingClientRect = () => ({ top: 0, height: viewport, width: 800 }) as DOMRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.dataset.bubbleKey) return { height: heightOf(this.dataset.bubbleKey) } as DOMRect;
    if (this === wrapper()) return { top: margin() - top } as DOMRect;
    if (this === content()) return { top: -top, height: contentHeight() } as DOMRect;
    return { top: 0, height: 0, width: 0 } as DOMRect;
  });
  /** One ResizeObserver pass: sizes are read first, then each observer hears of its changes. */
  const deliverResizes = () => {
    const sizeOf = (target: Element) =>
      target === scrollEl ? viewport : target === content() ? contentHeight() : undefined;
    const batches = observers.map((observed) => {
      const entries: ResizeObserverEntry[] = [];
      for (const [target, reported] of observed.targets) {
        const size = sizeOf(target);
        if (size === undefined || size === reported) continue;
        observed.targets.set(target, size);
        entries.push({
          target,
          contentRect: { height: size, width: 800 } as DOMRectReadOnly,
          borderBoxSize: [{ blockSize: size, inlineSize: 800 }],
          contentBoxSize: [{ blockSize: size, inlineSize: 800 }],
          devicePixelContentBoxSize: [],
        });
      }
      return { observed, entries };
    });
    for (const { observed, entries } of batches) {
      if (entries.length > 0) observed.callback(entries, {} as ResizeObserver);
    }
  };
  /** Each mounted row's top in the scroll content, as the browser lays it out. */
  const rowTops = () => {
    let y = margin() + parseFloat(wrapper()!.style.paddingTop || "0");
    return new Map(
      rows().map((row) => {
        const rowTop = y;
        y += heightOf(row.dataset.bubbleKey!) + gap;
        return [row.dataset.bubbleKey!, rowTop] as const;
      }),
    );
  };
  const contentAt = (viewportY: number) => {
    const y = top + viewportY;
    for (const [key, rowTop] of rowTops()) {
      if (y >= rowTop && y < rowTop + heightOf(key)) return { key, into: y - rowTop };
    }
    throw new Error(`no row under viewport y ${viewportY}`);
  };
  const viewportYOf = (point: { key: string; into: number }) => {
    const rowTop = rowTops().get(point.key);
    if (rowTop === undefined) throw new Error(`${point.key} is not mounted`);
    return rowTop + point.into - top;
  };
  return { deliverResizes, rowTops, contentAt, viewportYOf };
}

let installed: ReturnType<typeof layout> | null = null;

function List({ items, conversationId }: { items: Bubble[]; conversationId: string }) {
  const context = useStickToBottomContext() as Lock & { scrollRef: { current: HTMLElement } };
  lock = context;
  const [scrollEl, setScrollEl] = useState<HTMLElement | null>(null);
  // After the commit: StickToBottom attaches its scroll element after its children's layout effects.
  useEffect(() => {
    const el = context.scrollRef.current;
    installed = layout(el);
    setScrollEl(el);
  }, [context.scrollRef]);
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
      onGeometryChange={vi.fn()}
    />
  );
}

const conversation = (turns: number): Bubble[] =>
  Array.from({ length: turns }, (_, turn): Bubble => ({
    kind: "user",
    itemId: `lock-${turn}`,
    content: [{ type: "input_text", text: `message ${turn}` }],
  }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  observers.length = 0;
  heights.clear();
  lock = null;
  installed = null;
  useChatStore.setState({ conversationId: null });
});

/** Frames of 16ms, each followed by a ResizeObserver pass, as the browser runs them. */
async function frames(ms: number) {
  for (let elapsed = 0; elapsed < ms; elapsed += 16) {
    // eslint-disable-next-line no-await-in-loop -- each frame follows the last.
    await act(async () => {
      vi.advanceTimersByTime(16);
    });
    act(() => installed!.deliverResizes());
  }
}

let opened = 0;

/** A transcript in the real StickToBottom, its reader escaped 50px short of the end. */
async function escapedNearTheEnd() {
  vi.useFakeTimers({
    toFake: [
      "requestAnimationFrame",
      "cancelAnimationFrame",
      "performance",
      "setTimeout",
      "clearTimeout",
      "Date",
    ],
  });
  vi.stubGlobal("ResizeObserver", LayoutResizeObserver);
  // Its own conversation: the transcript remembers where each one was left.
  const conversationId = `lock-${++opened}`;
  useChatStore.setState({ conversationId });
  const items = conversation(40);
  render(
    <StickToBottom initial="instant" resize="instant">
      <StickToBottom.Content>
        <List items={items} conversationId={conversationId} />
      </StickToBottom.Content>
    </StickToBottom>,
  );
  await frames(100);
  const scrollEl = (lock as unknown as { scrollRef: { current: HTMLElement } }).scrollRef.current;
  const bottom = () => scrollEl.scrollHeight - viewport;
  expect(scrollEl.scrollTop).toBeGreaterThanOrEqual(bottom() - 2);

  // The reader scrolls up to 50px short of the end: escaped, but within the lock's 70px.
  act(() => {
    fireEvent.wheel(scrollEl, { deltaY: -100 });
    scrollEl.scrollTop = bottom() - 50;
    fireEvent.scroll(scrollEl);
  });
  await frames(100);
  expect(lock!.state.escapedFromLock).toBe(true);
  expect(lock!.state.isAtBottom).toBe(false);
  const point = installed!.contentAt(viewport / 2);
  const margin = () =>
    (scrollEl.firstElementChild!.firstElementChild as HTMLElement).style.marginTop;
  /** Rows wholly above the viewport, nearest first. */
  const rowsAbove = () =>
    [...installed!.rowTops()]
      .filter(([key, rowTop]) => rowTop + heightOf(key) < scrollEl.scrollTop)
      .map(([key]) => key)
      .reverse();
  /** A row's new height, as its own observer reports it to the virtualizer. */
  const measure = async (key: string, height: number) => {
    heights.set(key, height);
    const row = scrollEl.querySelector<HTMLElement>(`[data-bubble-key="${key}"]`)!;
    await act(async () => {
      virtualizerState.current!.resizeItem(Number(row.dataset.index), height);
    });
  };
  /** The reply streams on; the reader must stay where they were. */
  const streamOn = async () => {
    const last = items.at(-1)!;
    await measure(`user:${(last as { itemId: string }).itemId}`, rowHeight + 200);
    await frames(200);
  };
  const touchStart = () =>
    act(() => {
      fireEvent.touchStart(scrollEl, { touches: [{ clientY: 300 }] });
    });
  return { scrollEl, point, margin, rowsAbove, measure, streamOn, touchStart };
}

it("keeps an escaped reader near the end out of the bottom lock while a touch hold shifts the list", async () => {
  const reader = await escapedNearTheEnd();
  // Finger down; a row above re-measures taller. The browser reports the growth first,
  // then the row's own observer lets the hold shift the list with a margin.
  reader.touchStart();
  const [above] = reader.rowsAbove();
  heights.set(above!, rowHeight + 300);
  act(() => installed!.deliverResizes());
  await reader.measure(above!, rowHeight + 300);
  expect(reader.margin()).toBe("-300px");
  await frames(50);
  expect(lock!.state.escapedFromLock).toBe(true);
  expect(lock!.state.isAtBottom).toBe(false);

  await reader.streamOn();
  expect(Math.abs(installed!.viewportYOf(reader.point) - viewport / 2)).toBeLessThanOrEqual(1);
});

it("keeps the reader escaped when rows above grow on consecutive frames under a touch", async () => {
  const reader = await escapedNearTheEnd();
  // The rows' own observer, created before any margin: in the next pass it reports the
  // second row taller to the virtualizer after the library has seen the layout change.
  let armed = false;
  let measured = false;
  const [first, second] = reader.rowsAbove();
  const rowObserver = new ResizeObserver(() => {
    if (!armed || measured) return;
    measured = true;
    const row = reader.scrollEl.querySelector<HTMLElement>(`[data-bubble-key="${second}"]`)!;
    virtualizerState.current!.resizeItem(Number(row.dataset.index), rowHeight + 20);
  });
  rowObserver.observe(reader.scrollEl.firstElementChild!);
  act(() => installed!.deliverResizes());
  reader.touchStart();
  heights.set(first!, rowHeight + 300);
  act(() => installed!.deliverResizes());
  await reader.measure(first!, rowHeight + 300);
  // The next frame lays the second row out taller.
  heights.set(second!, rowHeight + 20);
  armed = true;
  await frames(50);
  expect(measured).toBe(true);
  expect(reader.margin()).toBe("-320px");
  expect(lock!.state.escapedFromLock).toBe(true);
  expect(lock!.state.isAtBottom).toBe(false);

  await reader.streamOn();
  expect(Math.abs(installed!.viewportYOf(reader.point) - viewport / 2)).toBeLessThanOrEqual(1);
});

it("keeps the reader escaped when a margin from rows that shrank is folded", async () => {
  const reader = await escapedNearTheEnd();
  reader.touchStart();
  // A row above shrinks under the finger; its margin makes up the difference.
  const [above] = reader.rowsAbove();
  await reader.measure(above!, rowHeight - 40);
  expect(reader.margin()).toBe("40px");
  await frames(50);
  // The finger lifts and the pane settles: folding the margin shrinks the list.
  act(() => {
    fireEvent.touchEnd(reader.scrollEl, { touches: [] });
  });
  await frames(300);
  expect(reader.margin()).toBe("");
  expect(lock!.state.escapedFromLock).toBe(true);
  expect(lock!.state.isAtBottom).toBe(false);

  await reader.streamOn();
  expect(Math.abs(installed!.viewportYOf(reader.point) - viewport / 2)).toBeLessThanOrEqual(1);
});

it("lets a jump to the bottom through while a touch margin is held", async () => {
  const reader = await escapedNearTheEnd();
  reader.touchStart();
  // Growth and its margin reach the library together: the list's height does not change.
  const [above] = reader.rowsAbove();
  await reader.measure(above!, rowHeight + 300);
  expect(reader.margin()).toBe("-300px");
  // The reader asks for the bottom before the next observer pass.
  act(() => {
    void lock!.scrollToBottom("instant");
  });
  await frames(100);
  expect(lock!.state.isAtBottom).toBe(true);
  expect(reader.scrollEl.scrollTop).toBeGreaterThanOrEqual(
    reader.scrollEl.scrollHeight - viewport - 2,
  );
});

it("lets a jump to the bottom through when the library then hears of a touch margin", async () => {
  const reader = await escapedNearTheEnd();
  reader.touchStart();
  // The growth reaches the library first; its margin is still to come when the reader
  // taps the jump-to-bottom button, outside the transcript.
  const [above] = reader.rowsAbove();
  heights.set(above!, rowHeight + 300);
  act(() => installed!.deliverResizes());
  await reader.measure(above!, rowHeight + 300);
  expect(reader.margin()).toBe("-300px");
  const button = document.createElement("button");
  document.body.append(button);
  act(() => {
    fireEvent.click(button);
    void lock!.scrollToBottom("instant");
  });
  await frames(100);
  button.remove();
  expect(lock!.state.isAtBottom).toBe(true);
  await reader.streamOn();
  expect(reader.scrollEl.scrollTop).toBeGreaterThanOrEqual(
    reader.scrollEl.scrollHeight - viewport - 2,
  );
});
