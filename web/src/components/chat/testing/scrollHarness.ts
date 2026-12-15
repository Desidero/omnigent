// A scroll pane with layout, for jsdom.
//
// Geometry comes from the DOM the component renders: a virtual row
// (`data-bubble-key`) or a block with a `data-testid` takes the height the
// caller gives for its key, and every other element stacks its children
// (inline padding, margins and row gap count; class names do not). The pane
// clamps scrollTop to its range, queues a scroll event when it moves, and
// delivers ResizeObserver callbacks when sizes change. Time and frames are
// explicit: `frame()` runs one frame in the browser's order (scroll events,
// animation frames, layout, resize observations), after 16ms of fake time.

import { act, fireEvent } from "@testing-library/react";
import type * as ReactVirtualModule from "@tanstack/react-virtual";
import { vi } from "vitest";
import { TRANSCRIPT_SCROLLBAR_DRAG_EVENT } from "@/pages/TranscriptScrollbar";

// The real core's, also where the test setup mocks the virtualizer: its iOS detection is cached.
const { _resetIOSDetectionForTests } =
  await vi.importActual<typeof ReactVirtualModule>("@tanstack/react-virtual");

export interface ScrollHarnessOptions {
  /** Height of the pane's viewport. */
  viewport: number;
  /** Height for a row's key or a block's test id; undefined lays it out from its children. */
  heightOf?: (key: string) => number | undefined;
  /** Which element is the pane. Default: the child of the `role="log"` element. */
  isPane?: (element: HTMLElement) => boolean;
  /** Report as iOS WebKit, and count a script write while a finger is down as a failure. */
  ios?: boolean;
  /**
   * Lay the pane out each time a node leaves it: the scroll position is clamped
   * to the range of the DOM as it stands then, before the rest of the commit's
   * changes apply. A worst case of the in-between layout an iOS trace showed.
   */
  layoutOnRemoval?: boolean;
  /** Fire `scrollend` once a frame passes with no scroll after one that scrolled. */
  scrollEnd?: boolean;
}

export interface ScrollWrite {
  top: number;
  duringTouch: boolean;
}

const FRAME_MS = 16;
const WIDTH = 800;

const defaultIsPane = (element: HTMLElement) =>
  element.parentElement?.getAttribute("role") === "log";

function px(value: string): number {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Fake ResizeObserver: deliveries are run by the harness. */
function depthOf(element: Element): number {
  let depth = 0;
  for (let node = element.parentElement; node; node = node.parentElement) depth += 1;
  return depth;
}

class HarnessResizeObserver {
  static all = new Set<HarnessResizeObserver>();
  readonly targets = new Map<Element, { width: number; height: number } | null>();
  private readonly callback: ResizeObserverCallback;
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    HarnessResizeObserver.all.add(this);
  }
  observe(target: Element) {
    if (!this.targets.has(target)) this.targets.set(target, null);
  }
  unobserve(target: Element) {
    this.targets.delete(target);
  }
  disconnect() {
    this.targets.clear();
    HarnessResizeObserver.all.delete(this);
  }
  /**
   * The entries for targets deeper than `minDepth` whose size changed since
   * their last delivery, and the shallowest depth among them.
   */
  gather(
    sizeOf: (element: Element) => { width: number; height: number },
    minDepth: number,
  ): { entries: ResizeObserverEntry[]; shallowest: number | null } {
    const entries: ResizeObserverEntry[] = [];
    let shallowest: number | null = null;
    for (const [target, last] of this.targets) {
      const size = sizeOf(target);
      if (last && last.width === size.width && last.height === size.height) continue;
      // The browser leaves a target no deeper than the last round's for the next frame.
      const depth = depthOf(target);
      if (depth <= minDepth) continue;
      shallowest = shallowest === null ? depth : Math.min(shallowest, depth);
      this.targets.set(target, size);
      const box = [{ blockSize: size.height, inlineSize: size.width }];
      entries.push({
        target,
        contentRect: {
          x: 0,
          y: 0,
          top: 0,
          left: 0,
          ...size,
          right: size.width,
          bottom: size.height,
        },
        borderBoxSize: box,
        contentBoxSize: box,
        devicePixelContentBoxSize: box,
      } as unknown as ResizeObserverEntry);
    }
    return { entries, shallowest };
  }

  broadcast(entries: ResizeObserverEntry[]): void {
    if (entries.length > 0) this.callback(entries, this as unknown as ResizeObserver);
  }
}

export interface ScrollHarness {
  /** The pane, once rendered. */
  pane: () => HTMLElement;
  /** Run `count` frames. */
  frame: (count?: number) => void;
  /** The steps of a frame, for tests that interleave inside one. */
  dispatchScroll: () => void;
  runAnimationFrames: () => void;
  layout: () => void;
  deliverResize: () => void;
  setViewport: (height: number) => void;
  /** Override one element's height (or a key's), as if its content changed. */
  setHeight: (target: HTMLElement | string, height: number | undefined) => void;
  /** Distance from the end. */
  distance: () => number;
  /** Where an element (or the row with this key) sits in the viewport. */
  viewportTop: (target: HTMLElement | string) => number;
  /** iOS rubber band: the pane reports this far past its end until `bounce(0)`. */
  bounce: (px: number) => void;
  /** The reader moves the pane (a native scroll, not a script write). */
  readerScrollsTo: (top: number) => void;
  wheel: (deltaY: number, target?: Element) => void;
  touchDown: (clientY: number, target?: Element) => void;
  /** Move the finger; the pane scrolls along unless `scrolls` is false (a tap's drift, sideways). */
  touchMove: (
    clientY: number,
    options?: { clientX?: number; scrolls?: boolean; target?: Element },
  ) => void;
  touchUp: () => void;
  key: (key: string, options?: { shiftKey?: boolean; scrollBy?: number; target?: Element }) => void;
  /** The app's scrollbar thumb: it reports the drag to `report`, writes scrollTop itself, then sends its event. */
  thumbDrag: (deltaTop: number, report?: (direction: "up" | "down") => void) => void;
  /** Start or end a selection drag inside the pane. */
  select: () => void;
  unselect: () => void;
  /** Script writes to scrollTop, in order. */
  writes: () => ScrollWrite[];
  clearWrites: () => void;
  dispose: () => void;
}

export function createScrollHarness(options: ScrollHarnessOptions): ScrollHarness {
  const isPane = options.isPane ?? defaultIsPane;
  let viewport = options.viewport;
  let top = 0;
  let scrollQueued = false;
  let scrollEndDue = false;
  let touching = false;
  let touchY = 0;
  let bounceBy = 0;
  const writes: ScrollWrite[] = [];
  const overrides = new Map<HTMLElement | string, number>();
  let frameCallbacks: { id: number; callback: FrameRequestCallback }[] = [];
  let nextFrameId = 1;

  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance", "Date"],
  });
  if (options.ios) {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15",
    );
  }
  _resetIOSDetectionForTests();

  const findPane = (): HTMLElement | null => {
    for (const element of document.querySelectorAll<HTMLElement>("*")) {
      if (isPane(element)) return element;
    }
    return null;
  };
  let paneCache: HTMLElement | null = null;
  const pane = () => {
    if (!paneCache?.isConnected) paneCache = findPane();
    if (!paneCache) throw new Error("scroll harness: no pane rendered");
    return paneCache;
  };
  const inPane = (element: Element) => {
    const current = paneCache?.isConnected ? paneCache : findPane();
    return current !== null && (element === current || current.contains(element));
  };

  const heightOf = (element: HTMLElement): number => {
    const override = overrides.get(element);
    if (override !== undefined) return override;
    const key = element.dataset.bubbleKey ?? element.dataset.testid;
    if (key !== undefined) {
      const keyed = overrides.get(key) ?? options.heightOf?.(key);
      if (keyed !== undefined) return keyed;
    }
    if (element.style.display === "none" || element.hidden) return 0;
    const style = element.style;
    let height = px(style.paddingTop) + px(style.paddingBottom);
    let count = 0;
    for (const child of element.children) {
      if (!(child instanceof HTMLElement)) continue;
      const childHeight = heightOf(child);
      if (childHeight === 0 && child.children.length === 0 && !child.dataset.bubbleKey) continue;
      height += px(child.style.marginTop) + childHeight + px(child.style.marginBottom);
      count++;
    }
    return Math.max(px(style.minHeight), height + px(style.rowGap) * Math.max(0, count - 1));
  };

  /** Top of an element inside the pane's content, from the top of the scrolled content. */
  const contentOffset = (element: HTMLElement): number => {
    const root = pane();
    let offset = 0;
    for (let node: HTMLElement = element; node !== root;) {
      const parent = node.parentElement;
      if (!parent) break;
      offset += px(parent.style.paddingTop) + px(node.style.marginTop);
      const gap = px(parent.style.rowGap);
      for (const sibling of parent.children) {
        if (sibling === node) break;
        if (!(sibling instanceof HTMLElement)) continue;
        const siblingHeight = heightOf(sibling);
        if (siblingHeight === 0 && sibling.children.length === 0 && !sibling.dataset.bubbleKey)
          continue;
        offset +=
          px(sibling.style.marginTop) + siblingHeight + px(sibling.style.marginBottom) + gap;
      }
      node = parent;
    }
    return offset;
  };

  const scrollHeight = () => {
    const root = pane();
    let height = 0;
    for (const child of root.children) {
      if (child instanceof HTMLElement) height += heightOf(child);
    }
    return Math.max(viewport, height);
  };
  const maxTop = () => Math.max(0, scrollHeight() - viewport);
  const clampTop = () => {
    const clamped = Math.max(0, Math.min(top, maxTop()));
    if (clamped !== top) {
      top = clamped;
      scrollQueued = true;
    }
    return top;
  };
  const scriptWrite = (value: number) => {
    writes.push({ top: value, duringTouch: touching });
    const before = top;
    top = Math.max(0, Math.min(value, maxTop()));
    if (top !== before) scrollQueued = true;
  };

  const proto = HTMLElement.prototype;
  const names = [
    "clientHeight",
    "clientWidth",
    "offsetHeight",
    "offsetWidth",
    "scrollHeight",
    "scrollTop",
  ] as const;
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const name of [...names, "getBoundingClientRect", "scrollTo"]) {
    saved.set(name, Object.getOwnPropertyDescriptor(proto, name));
  }
  const base = (name: string) => {
    for (let p: object | null = Element.prototype; p; p = Object.getPrototypeOf(p)) {
      const descriptor = Object.getOwnPropertyDescriptor(p, name);
      if (descriptor) return descriptor;
    }
    return saved.get(name);
  };
  const fallback = (name: string, element: HTMLElement) => {
    const descriptor = saved.get(name) ?? base(name);
    return descriptor?.get ? descriptor.get.call(element) : 0;
  };
  const originalRect = proto.getBoundingClientRect;
  Object.defineProperties(proto, {
    clientHeight: {
      configurable: true,
      get(this: HTMLElement) {
        if (!inPane(this)) return fallback("clientHeight", this);
        return this === pane() ? viewport : heightOf(this);
      },
    },
    clientWidth: {
      configurable: true,
      get(this: HTMLElement) {
        return inPane(this) ? WIDTH : fallback("clientWidth", this);
      },
    },
    offsetHeight: {
      configurable: true,
      get(this: HTMLElement) {
        if (!inPane(this)) return fallback("offsetHeight", this);
        return Math.round(this === pane() ? viewport : heightOf(this));
      },
    },
    offsetWidth: {
      configurable: true,
      get(this: HTMLElement) {
        return inPane(this) ? WIDTH : fallback("offsetWidth", this);
      },
    },
    scrollHeight: {
      configurable: true,
      get(this: HTMLElement) {
        if (!inPane(this)) return fallback("scrollHeight", this);
        return this === pane() ? scrollHeight() : heightOf(this);
      },
    },
    scrollTop: {
      configurable: true,
      get(this: HTMLElement) {
        if (inPane(this) && this === pane()) return clampTop() + bounceBy;
        return fallback("scrollTop", this);
      },
      set(this: HTMLElement, value: number) {
        if (inPane(this) && this === pane()) {
          scriptWrite(value);
          return;
        }
        const descriptor = base("scrollTop");
        descriptor?.set?.call(this, value);
      },
    },
    getBoundingClientRect: {
      configurable: true,
      writable: true,
      value(this: HTMLElement) {
        if (!inPane(this)) return originalRect.call(this);
        const root = pane();
        const y = this === root ? 0 : contentOffset(this) - clampTop();
        const height = this === root ? viewport : heightOf(this);
        return {
          x: 0,
          y,
          top: y,
          left: 0,
          width: WIDTH,
          height,
          right: WIDTH,
          bottom: y + height,
          toJSON() {},
        } as DOMRect;
      },
    },
    scrollTo: {
      configurable: true,
      writable: true,
      value(this: HTMLElement, arg?: ScrollToOptions | number, y?: number) {
        if (!(inPane(this) && this === pane())) return;
        const target = typeof arg === "object" ? arg.top : y;
        if (target !== undefined) scriptWrite(target);
      },
    },
  });

  const realRemoveChild = Node.prototype.removeChild;
  if (options.layoutOnRemoval) {
    Node.prototype.removeChild = function <T extends Node>(this: Node, child: T): T {
      const inside = this instanceof Element && inPane(this);
      const removed = realRemoveChild.call(this, child) as T;
      if (inside) clampTop();
      return removed;
    };
  }

  vi.stubGlobal("ResizeObserver", HarnessResizeObserver);
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    const id = nextFrameId++;
    frameCallbacks.push({ id, callback });
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    frameCallbacks = frameCallbacks.filter((entry) => entry.id !== id);
  });

  const sizeOf = (element: Element) => {
    if (!(element instanceof HTMLElement) || !inPane(element)) return { width: 0, height: 0 };
    return { width: WIDTH, height: element === pane() ? viewport : heightOf(element) };
  };

  const harness: ScrollHarness = {
    pane,
    dispatchScroll() {
      act(() => {
        clampTop();
        if (!scrollQueued) {
          if (scrollEndDue && options.scrollEnd) {
            scrollEndDue = false;
            pane().dispatchEvent(new Event("scrollend"));
          }
          return;
        }
        scrollQueued = false;
        scrollEndDue = !touching;
        fireEvent.scroll(pane());
      });
    },
    runAnimationFrames() {
      act(() => {
        const due = frameCallbacks;
        frameCallbacks = [];
        const now = performance.now();
        for (const { callback } of due) callback(now);
      });
    },
    layout() {
      act(() => {
        clampTop();
      });
    },
    deliverResize() {
      act(() => {
        // Observations repeat while callbacks change sizes, each round only for
        // targets deeper than the previous round's shallowest, as in the browser;
        // the rest wait for the next frame.
        let minDepth = -1;
        for (let round = 0; round < 10; round++) {
          // Sizes are read for every observer before any callback runs.
          let shallowest: number | null = null;
          const gathered = [...HarnessResizeObserver.all].map((observer) => {
            const gatheredRound = observer.gather(sizeOf, minDepth);
            const depth = gatheredRound.shallowest;
            if (depth !== null)
              shallowest = shallowest === null ? depth : Math.min(shallowest, depth);
            return { observer, entries: gatheredRound.entries };
          });
          for (const { observer, entries } of gathered) observer.broadcast(entries);
          clampTop();
          if (shallowest === null) break;
          minDepth = shallowest;
        }
      });
    },
    frame(count = 1) {
      for (let index = 0; index < count; index++) {
        act(() => {
          vi.advanceTimersByTime(FRAME_MS);
        });
        harness.dispatchScroll();
        harness.runAnimationFrames();
        harness.layout();
        harness.deliverResize();
      }
    },
    setViewport(height) {
      viewport = height;
    },
    setHeight(target, height) {
      if (height === undefined) overrides.delete(target);
      else overrides.set(target, height);
    },
    distance() {
      return Math.max(0, scrollHeight() - viewport - clampTop());
    },
    viewportTop(target) {
      const element =
        typeof target === "string"
          ? pane().querySelector<HTMLElement>(
              `[data-bubble-key="${CSS.escape(target)}"], [data-testid="${CSS.escape(target)}"]`,
            )
          : target;
      if (!element) throw new Error(`scroll harness: nothing rendered for ${String(target)}`);
      return contentOffset(element) - clampTop();
    },
    bounce(value) {
      if (value === bounceBy) return;
      bounceBy = value;
      scrollQueued = true;
    },
    readerScrollsTo(value) {
      const before = top;
      top = Math.max(0, Math.min(value, maxTop()));
      if (top !== before) scrollQueued = true;
    },
    wheel(deltaY, target) {
      act(() => {
        fireEvent.wheel(target ?? pane(), { deltaY });
      });
      harness.readerScrollsTo(top + deltaY);
    },
    touchDown(clientY, target) {
      touching = true;
      touchY = clientY;
      act(() => {
        fireEvent.touchStart(target ?? pane(), { touches: [{ clientX: 0, clientY }] });
      });
    },
    touchMove(clientY, { clientX = 0, scrolls = true, target } = {}) {
      act(() => {
        fireEvent.touchMove(target ?? pane(), { touches: [{ clientX, clientY }] });
      });
      if (scrolls) harness.readerScrollsTo(top + (touchY - clientY));
      touchY = clientY;
    },
    touchUp() {
      touching = false;
      act(() => {
        fireEvent.touchEnd(pane(), { touches: [] });
      });
    },
    key(key, { shiftKey = false, scrollBy = 0, target } = {}) {
      act(() => {
        fireEvent.keyDown(target ?? pane(), { key, shiftKey });
      });
      if (scrollBy !== 0) harness.readerScrollsTo(top + scrollBy);
    },
    thumbDrag(deltaTop, report) {
      act(() => {
        const element = pane();
        report?.(deltaTop < 0 ? "up" : "down");
        element.scrollTop = top + deltaTop;
        element.dispatchEvent(
          new CustomEvent(TRANSCRIPT_SCROLLBAR_DRAG_EVENT, {
            detail: { direction: deltaTop < 0 ? "up" : "down" },
          }),
        );
      });
    },
    select() {
      act(() => {
        const element = pane();
        fireEvent.pointerDown(element.firstElementChild ?? element);
        const range = document.createRange();
        range.selectNodeContents(element.firstElementChild ?? element);
        const selection = document.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
        document.dispatchEvent(new Event("selectionchange"));
      });
    },
    unselect() {
      act(() => {
        document.getSelection()?.removeAllRanges();
        fireEvent.pointerUp(pane());
      });
    },
    writes: () => [...writes],
    clearWrites() {
      writes.length = 0;
    },
    dispose() {
      for (const name of [...names, "getBoundingClientRect", "scrollTo"]) {
        const descriptor = saved.get(name);
        if (descriptor) Object.defineProperty(proto, name, descriptor);
        else Reflect.deleteProperty(proto, name);
      }
      Node.prototype.removeChild = realRemoveChild;
      for (const observer of [...HarnessResizeObserver.all]) observer.disconnect();
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
      vi.useRealTimers();
      _resetIOSDetectionForTests();
    },
  };
  return harness;
}
