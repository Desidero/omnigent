// The recorder over a fake pane, with frames and time under the test's
// control: when it samples, what it hears as the reader's, and what a record
// carries.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FollowProbe, FollowState, TranscriptFollow } from "../transcriptFollow";
import {
  MAX_NOTE_CHARS,
  POST_ROLL_MS,
  ScrollDiagnosticsRecorder,
  markScrollDiagnostics,
  resetScrollDiagnosticsRecordersForTests,
} from "./recorder";
import { RECORD_LIMITS, type ScrollDiagnosticsStore, memoryStore } from "./store";

const ROW = 200;
const ROWS = 40;
const VIEW = 600;

let clock = 0;
let frameQueue: FrameRequestCallback[] = [];
let detach: (() => void) | null = null;

beforeEach(() => {
  clock = 0;
  frameQueue = [];
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frameQueue.push(callback);
    return frameQueue.length;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {
    frameQueue = [];
  });
});

afterEach(() => {
  detach?.();
  detach = null;
  resetScrollDiagnosticsRecordersForTests();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const rect = (top: number, height: number) => new DOMRect(0, top, 400, height);

/** A pane of fixed rows, laid out from its scrollTop; row `tall` (if any) is `tallHeight` and holds two blocks. */
function fakePane({ tall = -1, tallHeight = 2000 } = {}) {
  const el = document.createElement("div");
  const block = document.createElement("div");
  const sidebar = document.createElement("button");
  el.append(block);
  document.body.append(sidebar, el);
  let top = 0;
  let tail = 0;
  /** Growth inside the tall row, above its second block. */
  let innerGrowth = 0;
  const heightOf = (index: number) => (index === tall ? tallHeight + innerGrowth : ROW);
  const startOf = (index: number) => {
    let offset = 0;
    for (let each = 0; each < index; each++) offset += heightOf(each);
    return offset;
  };
  const total = () => startOf(ROWS);
  Object.defineProperties(el, {
    scrollTop: { get: () => top, set: (value: number) => (top = value), configurable: true },
    scrollHeight: { get: () => total() + tail, configurable: true },
    clientHeight: { get: () => VIEW, configurable: true },
    clientWidth: { get: () => 400, configurable: true },
  });
  el.getBoundingClientRect = () => rect(0, VIEW);
  block.getBoundingClientRect = () => rect(-top, total());
  const rows = Array.from({ length: ROWS }, (_, index) => {
    const row = document.createElement("div");
    row.dataset.bubbleKey = `assistant:m-${index}`;
    row.dataset.index = String(index);
    row.getBoundingClientRect = () => rect(startOf(index) - top, heightOf(index));
    if (index === tall) {
      // A fold that opens above the reading point, and the paragraph being read.
      const fold = document.createElement("div");
      fold.getBoundingClientRect = () => rect(startOf(index) - top, 100 + innerGrowth);
      const paragraph = document.createElement("p");
      paragraph.getBoundingClientRect = () =>
        rect(startOf(index) + 100 + innerGrowth - top, tallHeight - 100);
      row.append(fold, paragraph);
    }
    block.append(row);
    return row;
  });
  return {
    el,
    block,
    rows,
    sidebar,
    startOf,
    end: () => total() + tail - VIEW,
    /** Something other than the reader moves the pane. */
    scrollTo: (value: number) => {
      top = value;
      el.dispatchEvent(new Event("scroll"));
    },
    /** Content below grows by `px`, with nothing pinning it. */
    grow: (px: number) => {
      tail += px;
    },
    /** The fold in the tall row opens by `px`, and nothing holds the reader's place. */
    openFold: (px: number) => {
      innerGrowth += px;
    },
  };
}

function fakeFollow(initial: Partial<FollowState>) {
  const state: FollowState = {
    following: false,
    lastTop: 0,
    intent: null,
    selecting: false,
    suspended: 0,
    endPending: false,
    looping: false,
    ...initial,
  };
  let probe: FollowProbe | null = null;
  const follow = {
    setProbe: (next: FollowProbe) => {
      probe = next;
      return () => {
        probe = null;
      };
    },
    getState: () => state,
  } as unknown as TranscriptFollow;
  return { follow, state, probe: () => probe! };
}

function start(
  pane: ReturnType<typeof fakePane>,
  follow: TranscriptFollow,
  session: { id: string } = { id: "s" },
): { recorder: ScrollDiagnosticsRecorder; store: ScrollDiagnosticsStore } {
  const store = memoryStore();
  const recorder = new ScrollDiagnosticsRecorder(
    {
      sessionId: () => session.id,
      appVersion: () => "1.2.3",
      history: () => ({ more: false, loading: false }),
      list: () => ({ header: null, rows: pane.block }),
      unvirtualized: () => false,
    },
    store,
    () => clock,
  );
  detach = recorder.attach(pane.el, follow);
  return { recorder, store };
}

/** `ms` of frames, `period` apart: timers due, then animation frames. */
function run(ms: number, period = 16) {
  for (let elapsed = 0; elapsed < ms; elapsed += period) {
    clock += period;
    vi.advanceTimersByTime(period);
    const due = frameQueue;
    frameQueue = [];
    for (const callback of due) callback(clock);
  }
}

/** The kinds saved, once every record's post-roll has passed. */
async function kinds(store: ScrollDiagnosticsStore) {
  run(POST_ROLL_MS + 100);
  return (await store.list()).map((record) => record.kind);
}

/** An escaped reader 40px into row 10. */
function escaped(options?: Parameters<typeof fakePane>[0]) {
  const pane = fakePane(options);
  pane.scrollTo(2040);
  const { follow, state } = fakeFollow({ following: false });
  return { pane, follow, state };
}

describe("sampling", () => {
  it.each([
    ["60 Hz", 16],
    ["120 Hz", 8],
  ])("keeps sampling until input no longer explains the view (%s)", async (_name, period) => {
    const pane = fakePane();
    pane.scrollTo(pane.end());
    const { follow, probe } = fakeFollow({ following: true });
    const { store } = start(pane, follow);
    run(200, period);
    pane.el.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 40 }));
    // The content grows and nothing pins it: the follower rests 40px short.
    pane.grow(40);
    probe().resized();
    run(1000, period);
    expect(await kinds(store)).toEqual(["lost-follow"]);
  });

  it("holds a shift for a frame, and drops it when the view comes back", async () => {
    const { pane, follow } = escaped();
    const { store } = start(pane, follow);
    run(100);
    // Sampled between a change and its correction.
    pane.scrollTo(2050);
    run(16);
    pane.scrollTo(2040);
    run(100);
    expect(await kinds(store)).toEqual([]);
    pane.scrollTo(2050);
    run(100);
    expect(await kinds(store)).toEqual(["escaped-shift"]);
  });
});

describe("reader input", () => {
  it("hears a finger lift from a row a render removed", async () => {
    const { pane, follow } = escaped();
    const { store } = start(pane, follow);
    run(100);
    const row = pane.rows[11]!;
    row.dispatchEvent(new TouchEvent("touchstart", { bubbles: true }));
    row.remove();
    row.dispatchEvent(new TouchEvent("touchend", { bubbles: true }));
    run(500);
    pane.scrollTo(2050);
    run(100);
    expect(await kinds(store)).toEqual(["escaped-shift"]);
  });

  it("does not take arrow keys outside the transcript for the reader's", async () => {
    const { pane, follow } = escaped();
    const { store } = start(pane, follow);
    run(100);
    pane.sidebar.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    pane.scrollTo(2050);
    run(100);
    expect(await kinds(store)).toEqual(["escaped-shift"]);
  });

  it("takes arrow keys in the transcript for the reader's", async () => {
    const { pane, follow } = escaped();
    const { store } = start(pane, follow);
    run(100);
    pane.rows[10]!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    pane.scrollTo(2080);
    run(100);
    expect(await kinds(store)).toEqual([]);
  });

  it("takes a selection drag's autoscroll for the reader's, until the pointer lifts", async () => {
    const { pane, follow, state } = escaped();
    const { store } = start(pane, follow);
    run(100);
    pane.rows[10]!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    state.selecting = true;
    // The browser autoscrolls the pane while the drag rests past its edge.
    for (let step = 1; step <= 20; step++) {
      pane.scrollTo(2040 + step * 20);
      run(50);
    }
    document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    state.selecting = false;
    run(500);
    expect(await kinds(store)).toEqual([]);
    pane.scrollTo(2450);
    run(100);
    expect(await kinds(store)).toEqual(["escaped-shift"]);
  });
});

describe("inside a row taller than the view", () => {
  it("sees the content being read move when its row's edges stay off screen", async () => {
    const { pane, follow } = escaped({ tall: 10, tallHeight: 2000 });
    // 300px into row 10's paragraph.
    pane.scrollTo(pane.startOf(10) + 400);
    const { store } = start(pane, follow);
    run(100);
    pane.openFold(60);
    pane.el.dispatchEvent(new Event("scroll"));
    run(100);
    expect(await kinds(store)).toEqual(["escaped-shift"]);
    const [record] = await store.list();
    expect(record!.details.inner).toBe(true);
    expect(record!.details.shift).toBe(60);
  });
});

describe("records", () => {
  it("carry only the conversation they happened in", async () => {
    const { pane, follow } = escaped();
    const session = { id: "A" };
    const { recorder, store } = start(pane, follow, session);
    pane.el.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -40 }));
    pane.scrollTo(2000);
    run(300);
    // Another conversation opens in the pane within the buffer's 15 seconds.
    session.id = "B";
    recorder.note({ type: "reset", reason: "conversation" });
    pane.scrollTo(2040);
    run(300);
    pane.scrollTo(2050);
    run(48);
    // Read when the anomaly fired, not when the record is written.
    session.id = "C";
    pane.el.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 40 }));
    run(POST_ROLL_MS + 100);
    const [record, ...rest] = await store.list();
    expect(rest).toEqual([]);
    expect(record!.kind).toBe("escaped-shift");
    expect(record!.sessionId).toBe("B");
    expect(record!.events[0]!.type).toBe("reset");
    expect(record!.events.some((event) => event.type === "input" && event.t <= 0)).toBe(false);
    // A second of what followed.
    expect(record!.events.at(-1)!.t).toBeGreaterThan(0);
    expect(record!.display.pane).toEqual({ width: 400, height: VIEW });
  });

  it("start the once-per-kind limit over in a new conversation", async () => {
    const { pane, follow } = escaped();
    const session = { id: "A" };
    const { recorder, store } = start(pane, follow, session);
    run(300);
    pane.scrollTo(2050);
    run(300);
    // Within the ten seconds one kind is limited to, another conversation opens.
    session.id = "B";
    recorder.note({ type: "reset", reason: "conversation" });
    pane.scrollTo(2040);
    run(300);
    pane.scrollTo(2050);
    run(POST_ROLL_MS + 100);
    const records = await store.list();
    expect(records.map((record) => [record.sessionId, record.kind])).toEqual([
      ["A", "escaped-shift"],
      ["B", "escaped-shift"],
    ]);
    expect(records[1]!.repeats).toBe(0);
  });

  it("stay under the record cap after 15 seconds of continuous frames", async () => {
    const { pane, follow } = escaped();
    const { store } = start(pane, follow);
    for (let frame = 0; frame < 15_000 / 16; frame++) {
      pane.el.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 3 }));
      pane.scrollTo(2040 + (frame % 400) * 3);
      run(16);
    }
    const saved = markScrollDiagnostics("jumped");
    run(100);
    expect(await saved).toBe(1);
    const [record] = await store.list();
    expect(record!.kind).toBe("manual");
    expect(record!.details.note).toBe("jumped");
    expect(record!.bytes).toBeLessThanOrEqual(RECORD_LIMITS.maxRecordBytes);
    expect(JSON.stringify(record).length).toBeLessThanOrEqual(RECORD_LIMITS.maxRecordBytes);
    // Frames older than three seconds are thinned to ten a second.
    const old = record!.events.filter((event) => event.type === "frame" && event.t < -3000);
    expect(old.length).toBeLessThanOrEqual(12 * 10 + 1);
    const recent = record!.events.filter((event) => event.type === "frame" && event.t >= -3000);
    expect(recent.length).toBeGreaterThan(150);
  });

  it("can be saved by hand after the transcript closed", async () => {
    const { pane, follow } = escaped();
    const { store } = start(pane, follow);
    pane.el.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -40 }));
    pane.scrollTo(2000);
    run(300);
    detach?.();
    detach = null;
    const saved = markScrollDiagnostics();
    run(100);
    expect(await saved).toBe(1);
    const [record] = await store.list();
    expect(record!.kind).toBe("manual");
    expect(record!.details.open).toBe(false);
    expect(record!.events.some((event) => event.type === "input")).toBe(true);
  });

  it("keep a hand-saved note short, and report a save that was not stored", async () => {
    const { pane, follow } = escaped();
    const { store } = start(pane, follow);
    run(100);
    const saved = markScrollDiagnostics("x".repeat(100_000));
    run(100);
    expect(await saved).toBe(1);
    const [record] = await store.list();
    expect(record!.details.note).toHaveLength(MAX_NOTE_CHARS);

    store.add = () => Promise.reject(new Error("quota"));
    const failed = markScrollDiagnostics("again");
    run(100);
    await expect(failed).rejects.toThrow("quota");
  });
});
