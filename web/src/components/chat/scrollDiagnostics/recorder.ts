// The DOM side of scroll diagnostics: listens to the pane and the follow
// controller, samples a frame after each paint while the pane moves or its
// content changes, keeps the last seconds of events, and saves a record when
// the detector reports an anomaly or the reader marks one. Nothing here
// changes the scroll, and nothing here may throw into the code that calls it.

import { isElectronShell, isNativeShell } from "@/lib/nativeBridge";
import { TRANSCRIPT_SCROLLBAR_DRAG_EVENT } from "@/pages/TranscriptScrollbar";
import { innerAnchorAt } from "../transcriptInRowAnchor";
import {
  type FollowProbe,
  type FollowState,
  type TranscriptFollow,
  keyScrollIntent,
} from "../transcriptFollow";
import {
  type Anomaly,
  type DetectorState,
  type DiagnosticEvent,
  type DiagnosticFrame,
  type DiagnosticHold,
  type DiagnosticInput,
  INITIAL_DETECTOR_STATE,
  type RowEdges,
  detectorDeadline,
  stepDetector,
} from "./detector";
import {
  type ScrollDiagnosticsDisplay,
  type ScrollDiagnosticsRecord,
  type ScrollDiagnosticsStore,
  scrollDiagnosticsStore,
} from "./store";

/** Events older than this are dropped from the buffer a record carries. */
export const BUFFER_MS = 15_000;
const BUFFER_MAX_EVENTS = 6000;
/** A record also carries what happened this long after its anomaly. */
export const POST_ROLL_MS = 1000;
/** Frames older than this before the anomaly are thinned to one per `THIN_MS`. */
const FULL_RATE_MS = 3000;
const THIN_MS = 100;
/** Unchanged frames sampled, after the detector's deadline, before the loop stops until the next change. */
const IDLE_FRAMES = 12;
/** A manual record's note is cut to this many characters. */
export const MAX_NOTE_CHARS = 500;

/** Find next or previous from the page (Cmd/Ctrl+G, F3), or opening find. */
function isFindKey(event: KeyboardEvent): boolean {
  if (event.key === "F3") return true;
  return (event.metaKey || event.ctrlKey) && /^[fg]$/i.test(event.key);
}

/** What the transcript's list knows about itself, read once per sampled frame. */
export interface RecorderList {
  /** Everything above the rows; its bottom is where the first row belongs. */
  header: HTMLElement | null;
  /** The block whose children are the mounted rows (`data-bubble-key`, `data-index`). */
  rows: HTMLElement | null;
  total?: number;
  range?: [number, number];
  count?: number;
  holdOffset?: number;
}

export interface RecorderContext {
  sessionId: () => string | null;
  appVersion: () => string | null;
  history: () => { more: boolean; loading: boolean };
  list: () => RecorderList;
  /** Every row is mounted: native find was opened in this conversation. */
  unvirtualized: () => boolean;
}

/** What a TanStack virtualizer and the list's elements tell a frame. */
export function describeListForDiagnostics(
  virtualizer: {
    getTotalSize: () => number;
    range: { startIndex: number; endIndex: number } | null;
    options: { count: number };
  },
  header: HTMLElement | null,
  wrapper: HTMLElement | null,
): RecorderList {
  const range = virtualizer.range;
  // Private in the library: the correction it holds back while a finger owns the scroll (iOS).
  const holdOffset: unknown = Reflect.get(virtualizer, "_holdOffset");
  return {
    header,
    rows: (wrapper?.lastElementChild as HTMLElement | null) ?? null,
    total: virtualizer.getTotalSize(),
    range: range ? [range.startIndex, range.endIndex] : undefined,
    count: virtualizer.options.count,
    holdOffset: typeof holdOffset === "number" ? holdOffset : undefined,
  };
}

type Untimed<E> = E extends unknown ? Omit<E, "t"> : never;
export type DiagnosticNote = Untimed<DiagnosticEvent>;

/** "desktop-app", "phone-app", "phone-browser" or "browser". */
export function platformApp(userAgent: string): string {
  if (isElectronShell()) return "desktop-app";
  if (isNativeShell()) return "phone-app";
  return /iPhone|iPad|iPod|Android|Mobile/.test(userAgent) ? "phone-browser" : "browser";
}

/** Browser family and major version, and the OS: nothing that tells one machine from another. */
export function coarseUserAgent(userAgent: string): string {
  const os = /iPhone|iPad|iPod/.test(userAgent)
    ? "iOS"
    : /Android/.test(userAgent)
      ? "Android"
      : /Mac OS X|Macintosh/.test(userAgent)
        ? "macOS"
        : /Windows/.test(userAgent)
          ? "Windows"
          : /Linux|X11/.test(userAgent)
            ? "Linux"
            : "other";
  const families: [string, RegExp][] = [
    ["Electron", /Electron\/(\d+)/],
    ["Firefox", /Firefox\/(\d+)/],
    ["Edge", /Edg\/(\d+)/],
    ["Chrome", /Chrome\/(\d+)/],
    ["Safari", /Version\/(\d+)[^ ]* .*Safari/],
  ];
  for (const [name, pattern] of families) {
    const match = pattern.exec(userAgent);
    if (match) return `${name} ${match[1]} / ${os}`;
  }
  return `${/AppleWebKit/.test(userAgent) ? "WebKit" : "other"} / ${os}`;
}

const round = (value: number) => Math.round(value * 10) / 10;

/** The pixel ratio, an estimate of the page zoom, pinch zoom and the pane's size. */
function displayOf(el: HTMLElement | null): ScrollDiagnosticsDisplay {
  const view = el?.ownerDocument.defaultView ?? (typeof window === "undefined" ? null : window);
  const zoom =
    view && view.outerWidth > 0 && view.innerWidth > 0
      ? Math.round((view.outerWidth / view.innerWidth) * 100) / 100
      : null;
  return {
    dpr: view?.devicePixelRatio ?? 1,
    zoom,
    visualScale: view?.visualViewport?.scale ?? null,
    pane: el ? { width: round(el.clientWidth), height: round(el.clientHeight) } : null,
  };
}

function holdOf(state: FollowState): DiagnosticHold | null {
  if (state.suspended > 0) return "suspend";
  if (state.selecting) return "select";
  if (state.looping) return "loop";
  return null;
}

function sameEdges(a: readonly RowEdges[], b: readonly RowEdges[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (row, index) =>
        row.key === b[index]!.key &&
        row.offset === b[index]!.offset &&
        row.bottom === b[index]!.bottom,
    )
  );
}

function sameFrame(a: DiagnosticFrame, b: DiagnosticFrame): boolean {
  return (
    a.top === b.top &&
    a.height === b.height &&
    a.client === b.client &&
    a.width === b.width &&
    a.dpr === b.dpr &&
    a.following === b.following &&
    a.hold === b.hold &&
    a.endPending === b.endPending &&
    sameEdges(a.anchors, b.anchors) &&
    a.rows?.top === b.rows?.top &&
    a.rows?.bottom === b.rows?.bottom &&
    a.list?.top === b.list?.top &&
    a.list?.bottom === b.list?.bottom &&
    a.total === b.total &&
    a.range?.[0] === b.range?.[0] &&
    a.range?.[1] === b.range?.[1] &&
    a.holdOffset === b.holdOffset &&
    a.touching === b.touching &&
    a.pointerHeld === b.pointerHeld
  );
}

/** The first of `rows` whose bottom is below `paneTop`: rows are in order, so a binary search. */
function firstVisibleRow(rows: HTMLCollection, paneTop: number): HTMLElement | null {
  let low = 0;
  let high = rows.length - 1;
  let found: HTMLElement | null = null;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const row = rows[middle] as HTMLElement;
    if (row.getBoundingClientRect().bottom - paneTop > 0.5) {
      found = row;
      high = middle - 1;
    } else low = middle + 1;
  }
  return found;
}

/** The row at the top of the view and, when it starts above, the next one whose top is in view. */
function readerRows(rows: HTMLCollection, paneTop: number, height: number): HTMLElement[] {
  const first = firstVisibleRow(rows, paneTop);
  if (!first || first.getBoundingClientRect().top - paneTop >= -0.5) return first ? [first] : [];
  const next = first.nextElementSibling as HTMLElement | null;
  return next && next.getBoundingClientRect().top - paneTop < height ? [first, next] : [first];
}

function edgesOf(row: HTMLElement | null, paneTop: number): RowEdges | null {
  const key = row?.dataset.bubbleKey;
  if (!row || key === undefined) return null;
  const rect = row.getBoundingClientRect();
  return { key, offset: round(rect.top - paneTop), bottom: round(rect.bottom - paneTop) };
}

function boxOf(node: Element | Text): DOMRect {
  if (node instanceof Element) return node.getBoundingClientRect();
  const range = node.ownerDocument.createRange();
  range.selectNodeContents(node);
  return range.getBoundingClientRect();
}

/** Run `call`; a failure in diagnostics never reaches the transcript. */
function safely(call: () => void): void {
  try {
    call();
  } catch {
    // Diagnostics only: a missed event is better than a broken list.
  }
}

interface PendingRecord {
  anomaly: Anomaly;
  before: DiagnosticEvent[];
  after: DiagnosticEvent[];
  meta: Pick<ScrollDiagnosticsRecord, "at" | "sessionId" | "appVersion" | "platform" | "display">;
  timer: ReturnType<typeof setTimeout> | null;
}

/** The events a record carries: frames older than a few seconds thinned, the rest whole. */
export function thinEvents(events: readonly DiagnosticEvent[], at: number): DiagnosticEvent[] {
  const kept: DiagnosticEvent[] = [];
  let lastFrame: DiagnosticFrame | null = null;
  for (const event of events) {
    if (event.type !== "frame" || event.t >= at - FULL_RATE_MS) {
      kept.push(event);
      continue;
    }
    const changedState =
      lastFrame !== null &&
      (lastFrame.following !== event.following || lastFrame.hold !== event.hold);
    if (lastFrame === null || changedState || event.t - lastFrame.t >= THIN_MS) {
      kept.push(event);
      lastFrame = event;
    }
  }
  return kept;
}

const recorders = new Set<ScrollDiagnosticsRecorder>();
let lastRecorder: ScrollDiagnosticsRecorder | null = null;

/**
 * Save the last 15 seconds now, as a `manual` record: of every open
 * transcript, or else of the last one open (its buffer up to when it closed).
 * Resolves to how many records it saved once they are stored; rejects if
 * storing one failed.
 */
export async function markScrollDiagnostics(note?: string): Promise<number> {
  const targets = recorders.size > 0 ? [...recorders] : lastRecorder ? [lastRecorder] : [];
  // Every buffer is taken now, before the first await.
  await Promise.all(targets.map((recorder) => recorder.mark(note)));
  return targets.length;
}

/** An open transcript's recorder, and the one a mark falls back to once none is open. */
function remember(recorder: ScrollDiagnosticsRecorder): void {
  recorders.add(recorder);
  lastRecorder = recorder;
}

/** Forget the recorders, for tests. */
export function resetScrollDiagnosticsRecordersForTests(): void {
  recorders.clear();
  lastRecorder = null;
}

export class ScrollDiagnosticsRecorder {
  private el: HTMLElement | null = null;
  private follow: TranscriptFollow | null = null;
  private buffer: DiagnosticEvent[] = [];
  private detector: DetectorState = INITIAL_DETECTOR_STATE;
  private frameId: number | null = null;
  private paintTimer: ReturnType<typeof setTimeout> | null = null;
  private idle = 0;
  private lastFrame: DiagnosticFrame | null = null;
  private lastStored: DiagnosticFrame | null = null;
  private touching = false;
  private pointerHeld = false;
  private pointerInPane = false;
  /** The content at the top of the view inside a tall row, last frame. */
  private innerNode: { key: string; node: Element | Text } | null = null;
  /** The controller's resize observer delivered in this task. */
  private inResize = false;
  private pending: PendingRecord[] = [];

  private readonly context: RecorderContext;
  private readonly store: ScrollDiagnosticsStore;
  private readonly now: () => number;

  constructor(
    context: RecorderContext,
    store: ScrollDiagnosticsStore = scrollDiagnosticsStore(),
    now: () => number = () => performance.now(),
  ) {
    this.context = context;
    this.store = store;
    this.now = now;
  }

  /** Hear `el` and `follow`, and sample while they change. Returns the teardown. */
  attach(el: HTMLElement, follow: TranscriptFollow): () => void {
    this.el = el;
    this.follow = follow;
    remember(this);
    const doc = el.ownerDocument;
    const view = doc.defaultView;
    const inPane = (target: EventTarget | null) => target instanceof Node && el.contains(target);
    const onScrollbar = (target: EventTarget | null) =>
      target instanceof Element && target.closest("[data-transcript-scrollbar]") !== null;
    const input = (kind: DiagnosticInput) => {
      this.note({ type: "input", input: kind });
    };
    // Capture on the document: heard before the controller's own listeners act on it.
    const onWheel = (event: Event) => {
      if (inPane(event.target)) input("wheel");
    };
    // A finger lifting from a row a render removed reaches only that row.
    const touchTargets = new Set<EventTarget>();
    const releaseTouchTargets = () => {
      for (const target of touchTargets)
        for (const type of ["touchend", "touchcancel"])
          target.removeEventListener(type, onTouchEnd);
      touchTargets.clear();
    };
    const onTouchEnd = (event: Event) => {
      if (!this.touching || (event as TouchEvent).touches.length > 0) return;
      this.touching = false;
      releaseTouchTargets();
      input("touch");
    };
    const onTouchStart = (event: Event) => {
      if (!inPane(event.target)) return;
      this.touching = true;
      const target = event.target;
      if (target && !touchTargets.has(target)) {
        touchTargets.add(target);
        for (const type of ["touchend", "touchcancel"])
          target.addEventListener(type, onTouchEnd, { passive: true });
      }
      input("touch");
    };
    // A pointer held in the pane drives it: a selection drag's autoscroll, a
    // middle-click autoscroll, the scrollbar.
    const onPointerDown = (event: Event) => {
      const target = event.target;
      this.pointerInPane = inPane(target);
      const scrollbar = target === el || onScrollbar(target);
      if (!scrollbar && !this.pointerInPane) return;
      this.pointerHeld = true;
      input(scrollbar ? "scrollbar" : "pointer");
    };
    const onPointerUp = () => {
      if (!this.pointerHeld) return;
      this.pointerHeld = false;
      input("pointer");
    };
    // A release outside the window may never arrive.
    const onBlur = () => {
      this.pointerHeld = false;
      this.kick();
    };
    // The controller's own attribution: keys in the sidebar or a text field do not count.
    const onKeyDown = (event: Event) => {
      const key = event as KeyboardEvent;
      if (isFindKey(key)) input("find");
      else if (keyScrollIntent(key, el, this.pointerInPane)) input("key");
    };
    const onFocusIn = (event: Event) => {
      if (inPane(event.target)) input("focus");
    };
    const onThumbDrag = () => input("scrollbar");
    const onChange = () => this.kick();
    const listeners: [EventTarget, string, EventListener, AddEventListenerOptions][] = [
      [doc, "wheel", onWheel, { capture: true, passive: true }],
      [doc, "touchstart", onTouchStart, { capture: true, passive: true }],
      [doc, "touchend", onTouchEnd, { capture: true, passive: true }],
      [doc, "touchcancel", onTouchEnd, { capture: true, passive: true }],
      [doc, "pointerdown", onPointerDown, { capture: true, passive: true }],
      [doc, "pointerup", onPointerUp, { capture: true, passive: true }],
      [doc, "pointercancel", onPointerUp, { capture: true, passive: true }],
      // Capture, as for the rest: the controller acts on a key while it bubbles. A
      // key a widget then takes still counts, which only excuses the next 250 ms.
      [doc, "keydown", onKeyDown, { capture: true, passive: true }],
      [doc, "focusin", onFocusIn, { capture: true, passive: true }],
      [el, TRANSCRIPT_SCROLLBAR_DRAG_EVENT, onThumbDrag, { passive: true }],
      [el, "scroll", onChange, { passive: true }],
    ];
    if (view) listeners.push([view, "blur", onBlur, { passive: true }]);
    for (const [target, type, listener, options] of listeners)
      target.addEventListener(type, listener, options);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(onChange);
    observer?.observe(el);
    if (el.firstElementChild) observer?.observe(el.firstElementChild);
    const probe: FollowProbe = {
      transition: (event, before, after, distance) =>
        safely(() => {
          // An end command settling can leave the DOM as it was: sample the verdict.
          this.kick();
          if (before.following !== after.following) {
            this.note({
              type: "follow",
              following: after.following,
              cause: event.type,
              distance: round(distance),
            });
          }
          const was = holdOf(before);
          const is = holdOf(after);
          if (was !== is) {
            if (was) this.note({ type: "hold", hold: was, on: false });
            if (is) this.note({ type: "hold", hold: is, on: true });
          }
        }),
      request: (request) => this.note({ type: "app", request }),
      resized: () =>
        safely(() => {
          this.note({ type: "resize" });
          if (this.inResize) return;
          this.inResize = true;
          queueMicrotask(() => {
            this.inResize = false;
          });
        }),
      pinned: (via) => this.note({ type: "pin", via, after: this.inResize ? "resize" : null }),
    };
    const unprobe = follow.setProbe(probe);
    this.kick();
    return () => {
      unprobe();
      for (const [target, type, listener, options] of listeners)
        target.removeEventListener(type, listener, options);
      observer?.disconnect();
      releaseTouchTargets();
      if (this.frameId !== null) cancelAnimationFrame(this.frameId);
      if (this.paintTimer !== null) clearTimeout(this.paintTimer);
      this.frameId = null;
      this.paintTimer = null;
      for (const record of [...this.pending]) this.finishQuietly(record);
      recorders.delete(this);
      this.el = null;
      this.follow = null;
    };
  }

  /** Record an event the list knows the reason for (a prepend, a size correction, a restore). */
  note(event: DiagnosticNote): void {
    safely(() => {
      this.push({ ...event, t: this.now() } as DiagnosticEvent);
      this.kick();
    });
  }

  /** The virtualizer wrote scrollTop from `from` to `to` (`adjustments` for size corrections). */
  noteWrite(from: number, to: number, adjustments: number, smooth: boolean): void {
    this.note({
      type: "write",
      from: round(from),
      to: round(to),
      adjustments: round(adjustments),
      smooth,
    });
  }

  /** `decide` as the virtualizer's size-change predicate, reporting each answer and its rule. */
  wrapAdjust<
    Item extends { key: unknown; start: number },
    Instance extends { scrollOffset: number | null },
  >(
    decide: (item: Item, delta: number, instance: Instance) => { adjust: boolean; rule: string },
  ): (item: Item, delta: number, instance: Instance) => boolean {
    return (item, delta, instance) => {
      const verdict = decide(item, delta, instance);
      safely(() =>
        this.note({
          type: "adjust",
          key: String(item.key),
          delta: round(delta),
          adjusted: verdict.adjust,
          rule: verdict.rule,
          start: round(item.start - (instance.scrollOffset ?? 0)),
        }),
      );
      return verdict.adjust;
    };
  }

  /** Save the buffer now as a `manual` record, with `note`; settles once it is stored. */
  mark(note?: string): Promise<void> {
    try {
      const t = this.now();
      this.prune(t);
      const anomaly: Anomaly = {
        kind: "manual",
        t,
        details: { note: note?.slice(0, MAX_NOTE_CHARS) ?? null, open: this.el !== null },
        repeats: 0,
      };
      return this.finish(this.begin(anomaly));
    } catch (error) {
      return Promise.reject(error);
    }
  }

  /** The buffer as it stands, for tests. */
  events(): readonly DiagnosticEvent[] {
    return this.buffer;
  }

  private kick(): void {
    this.idle = 0;
    if (this.frameId !== null || this.paintTimer !== null || !this.el) return;
    this.frameId = requestAnimationFrame(this.onFrame);
  }

  // Sampled after the frame painted: a size change the virtualizer corrects
  // before paint (its resize observer) was never seen and is not a jump.
  private onFrame = (): void => {
    this.frameId = null;
    this.paintTimer = setTimeout(this.afterPaint, 0);
  };

  private afterPaint = (): void => {
    this.paintTimer = null;
    if (!this.el) return;
    safely(() => {
      const frame = this.sample();
      const changed = this.lastFrame === null || !sameFrame(frame, this.lastFrame);
      this.lastFrame = frame;
      this.idle = changed ? 0 : this.idle + 1;
      this.push(frame);
      // Input still explains the view, or a shift waits for its confirming frame: keep sampling.
      if (frame.t <= detectorDeadline(this.detector)) this.idle = 0;
    });
    if (this.idle < IDLE_FRAMES && this.el) this.frameId = requestAnimationFrame(this.onFrame);
  };

  private push(event: DiagnosticEvent): void {
    let kept = true;
    if (event.type === "frame") {
      // Unchanged frames still count for the detector, which counts settled frames.
      kept = this.lastStored === null || !sameFrame(event, this.lastStored);
      if (kept) {
        this.buffer.push(event);
        this.lastStored = event;
      }
    } else {
      if (event.type === "reset") {
        // A record from the new conversation carries nothing from the old one.
        for (const record of [...this.pending]) this.finishQuietly(record);
        this.buffer = [];
        this.lastFrame = null;
        this.lastStored = null;
        this.innerNode = null;
      }
      this.buffer.push(event);
    }
    if (kept)
      for (const record of this.pending)
        if (event.t <= record.anomaly.t + POST_ROLL_MS) record.after.push(event);
    this.prune(event.t);
    const { state, anomalies } = stepDetector(this.detector, event);
    this.detector = state;
    for (const anomaly of anomalies) this.save(anomaly);
  }

  private prune(now: number): void {
    const cutoff = now - BUFFER_MS;
    let drop = 0;
    while (drop < this.buffer.length && this.buffer[drop]!.t < cutoff) drop++;
    drop = Math.max(drop, this.buffer.length - BUFFER_MAX_EVENTS);
    if (drop > 0) this.buffer.splice(0, drop);
  }

  private sample(): DiagnosticFrame {
    const el = this.el!;
    const paneTop = el.getBoundingClientRect().top;
    const client = el.clientHeight;
    const list = this.context.list();
    const history = this.context.history();
    const state = this.follow?.getState();
    const unvirtualized = this.context.unvirtualized();
    const previousInner = this.innerNode;
    this.innerNode = null;
    let rows: DiagnosticFrame["rows"] = null;
    let anchors: RowEdges[] = [];
    const tracked: RowEdges[] = [];
    let region: DiagnosticFrame["list"] = null;
    const block = list.rows;
    if (block) {
      const children = block.children;
      const first = children[0] as HTMLElement | undefined;
      const last = children[children.length - 1] as HTMLElement | undefined;
      if (first && last) {
        const index = Number(first.dataset.index);
        rows = {
          top: round(first.getBoundingClientRect().top - paneTop),
          bottom: round(last.getBoundingClientRect().bottom - paneTop),
          first: Number.isFinite(index) ? index : null,
        };
        const readers = readerRows(children, paneTop, client);
        anchors = readers.flatMap((row) => edgesOf(row, paneTop) ?? []);
        const tall = readers.length === 1 ? readers[0]! : null;
        const tallRect = tall?.getBoundingClientRect();
        const tallKey = tall?.dataset.bubbleKey;
        // Inside a row taller than the view, what the reader reads is its content at the top.
        if (
          tall &&
          tallRect &&
          tallKey !== undefined &&
          tallRect.top < paneTop - 0.5 &&
          tallRect.bottom > paneTop + client + 0.5
        ) {
          const key = `${tallKey}#inner`;
          // The same content while it stays in view, so a frame compares like with like.
          const kept = previousInner?.key === key && tall.contains(previousInner.node);
          const keptBox = kept ? boxOf(previousInner.node) : null;
          const node =
            keptBox && keptBox.bottom > paneTop && keptBox.top < paneTop + client
              ? previousInner!.node
              : innerAnchorAt(tall, paneTop);
          if (node) {
            const box = boxOf(node);
            anchors.push({
              key,
              offset: round(box.top - paneTop),
              bottom: round(box.bottom - paneTop),
              inner: true,
            });
            this.innerNode = { key, node };
          }
        }
      }
      for (const previous of this.lastFrame?.anchors ?? []) {
        if (previous.inner) continue;
        const edges =
          anchors.find((anchor) => anchor.key === previous.key) ??
          edgesOf(
            block.querySelector<HTMLElement>(
              `:scope > [data-bubble-key="${CSS.escape(previous.key)}"]`,
            ),
            paneTop,
          );
        if (edges) tracked.push(edges);
      }
      if (previousInner?.node.isConnected) {
        const box = boxOf(previousInner.node);
        tracked.push({
          key: previousInner.key,
          offset: round(box.top - paneTop),
          bottom: round(box.bottom - paneTop),
          inner: true,
        });
      }
      const headerBottom = list.header
        ? list.header.getBoundingClientRect().bottom - paneTop
        : null;
      region = {
        top: round(headerBottom ?? rows?.top ?? 0),
        bottom: round(block.getBoundingClientRect().bottom - paneTop),
      };
    }
    return {
      type: "frame",
      t: this.now(),
      top: round(el.scrollTop),
      height: round(el.scrollHeight),
      client: round(client),
      width: round(el.clientWidth),
      dpr: el.ownerDocument.defaultView?.devicePixelRatio ?? 1,
      following: state?.following ?? false,
      hold: state ? holdOf(state) : null,
      endPending: state?.endPending ?? false,
      anchors,
      tracked,
      rows,
      list: region,
      total: list.total === undefined ? undefined : round(list.total),
      range: list.range,
      count: list.count,
      holdOffset: list.holdOffset === undefined ? undefined : round(list.holdOffset),
      touching: this.touching,
      pointerHeld: this.pointerHeld,
      unvirtualized,
      // Find's bar holds focus while it moves the pane between matches.
      find: unvirtualized && !el.ownerDocument.hasFocus(),
      moreHistory: history.more,
      loadingHistory: history.loading,
    };
  }

  /** A record of `anomaly`: what describes the moment is read now. */
  private begin(anomaly: Anomaly): PendingRecord {
    const userAgent = typeof navigator === "undefined" ? "" : navigator.userAgent;
    const record: PendingRecord = {
      anomaly,
      before: this.buffer.slice(),
      after: [],
      meta: {
        at: new Date().toISOString(),
        sessionId: this.context.sessionId(),
        appVersion: this.context.appVersion(),
        platform: { app: platformApp(userAgent), ua: coarseUserAgent(userAgent) },
        display: displayOf(this.el),
      },
      timer: null,
    };
    this.pending.push(record);
    return record;
  }

  /** Save `anomaly` once its post-roll has passed. */
  private save(anomaly: Anomaly): void {
    const record = this.begin(anomaly);
    record.timer = setTimeout(() => this.finishQuietly(record), POST_ROLL_MS);
  }

  /** Store `record`; only a manual save reports a failure. */
  private finishQuietly(record: PendingRecord): void {
    this.finish(record).catch(() => {});
  }

  private finish(record: PendingRecord): Promise<void> {
    if (record.timer !== null) clearTimeout(record.timer);
    this.pending = this.pending.filter((each) => each !== record);
    const store = this.store;
    // Off the frame: serializing the buffer can take a few milliseconds.
    return new Promise((resolve, reject) => {
      setTimeout(() => {
        try {
          const { anomaly } = record;
          const events = [...thinEvents(record.before, anomaly.t), ...record.after].map(
            (event) => ({ ...event, t: Math.round(event.t - anomaly.t) }),
          );
          store
            .add({
              ...record.meta,
              kind: anomaly.kind,
              details: anomaly.details,
              repeats: anomaly.repeats,
              events,
              truncatedEvents: 0,
              bytes: 0,
            })
            .then(resolve, reject);
        } catch (error) {
          reject(error);
        }
      }, 0);
    });
  }
}
