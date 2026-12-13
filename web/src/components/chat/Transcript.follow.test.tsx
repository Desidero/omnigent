// The transcript's list on real TanStack Virtual core, over the scroll harness:
// follow, Jump to latest and their pins against the library's own measuring,
// corrections and iOS holds.

import { cleanup, fireEvent } from "@testing-library/react";
import type * as ReactVirtualModule from "@tanstack/react-virtual";
import { afterEach, expect, it, vi } from "vitest";
import type { Bubble } from "@/lib/renderItems";
import type * as ChatBubblePartsModule from "./chatBubbleParts";
import type { ScrollHarness } from "./testing/scrollHarness";
import {
  type MountedTranscript,
  mountTranscript,
  resetTranscriptHarness,
} from "./testing/transcriptHarness";

type RealVirtualizer = ReturnType<typeof ReactVirtualModule.useVirtualizer>;
const virtualizerState = vi.hoisted(() => ({ current: null as unknown }));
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
vi.mock("./chatBubbleParts", async (importOriginal) => {
  const original = await importOriginal<typeof ChatBubblePartsModule>();
  return {
    ...original,
    // A block the harness sizes by its key, for the list without virtualization.
    BubbleView: ({ bubble }: { bubble: Bubble }) => (
      <div data-testid={original.bubbleKey(bubble)} />
    ),
  };
});

// Thousands of rows, frame by frame: slow under a loaded runner.
vi.setConfig({ testTimeout: 30_000 });

const VIEWPORT = 600;
// A new conversation per test: the transcript remembers where each one was left.
let conversation = 0;

let mounted: MountedTranscript | null = null;

afterEach(() => {
  cleanup();
  resetTranscriptHarness(mounted);
  mounted = null;
});

const user = (index: number): Bubble => ({
  kind: "user",
  itemId: `m-${index}`,
  content: [{ type: "input_text", text: `message ${index}` }],
});
const indexOf = (key: string) => Number(key.replace("user:m-", ""));

/** Mount `count` rows whose real heights come from `heightOf(index)`. */
async function mount(
  count: number,
  heightOf: (index: number) => number,
  { ios = false, plain = false }: { ios?: boolean; plain?: boolean } = {},
) {
  conversation += 1;
  const heights = new Map<number, number>();
  const bubbles = Array.from({ length: count }, (_, index) => user(index));
  mounted = await mountTranscript(
    { bubbles, conversationId: `follow-${conversation}`, plain },
    {
      viewport: VIEWPORT,
      ios,
      heightOf: (key) =>
        key.startsWith("user:m-")
          ? (heights.get(indexOf(key)) ?? heightOf(indexOf(key)))
          : undefined,
    },
  );
  return {
    h: mounted.h,
    follow: mounted.follow,
    virtualizer: () => virtualizerState.current as RealVirtualizer,
    setRowHeight: (index: number, height: number) => heights.set(index, height),
  };
}

const frames = (_h: ScrollHarness, count = 1) => mounted!.frames(count);
const settle = (_h: ScrollHarness, limit?: number) => mounted!.settle(limit);

/** Momentum frames after the finger lifted: the pane moves up by each step, with no input. */
async function momentum(h: ScrollHarness, steps: number[]) {
  for (const step of steps) {
    h.readerScrollsTo(h.pane().scrollTop - step);
    // oxlint-disable-next-line no-await-in-loop -- one frame after another
    await frames(h);
  }
}

/**
 * Mixed real heights against the 280px estimate, in both directions: runs of
 * short rows that shrink the end under a jump (the browser clamps), then tall
 * rows that grow it again before the next scroll event.
 */
const mixed = (index: number) => {
  const pattern = [40, 36, 52, 44, 1_400, 60, 32, 900, 48, 0];
  return pattern[index % pattern.length]!;
};

it("opens a long session at its true end", async () => {
  const { h, follow } = await mount(3_000, mixed);
  await settle(h);
  expect(follow().following).toBe(true);
  expect(h.distance()).toBeLessThanOrEqual(1);
});

it("Jump to latest across thousands of mis-estimated rows reaches the true end without input", async () => {
  const { h, follow } = await mount(3_215, mixed);
  await settle(h);
  // The reader goes to the top of the session.
  h.wheel(-h.pane().scrollTop);
  await settle(h);
  expect(follow().following).toBe(false);
  h.clearWrites();
  follow().jumpToLatest();
  await settle(h);
  expect(follow().following).toBe(true);
  expect(h.distance()).toBeLessThanOrEqual(1);
  // Bounded: the command retargets, it does not restart once per correction.
  expect(h.writes().length).toBeLessThan(60);
});

it.each([
  ["taller", () => 900],
  ["shorter", () => 30],
])(
  "Jump to latest reaches the end when every row is %s than estimated",
  async (_name, heightOf) => {
    const { h, follow } = await mount(3_000, heightOf);
    await settle(h);
    h.wheel(-h.pane().scrollTop);
    await settle(h);
    follow().jumpToLatest();
    await settle(h);
    expect(follow().following).toBe(true);
    expect(h.distance()).toBeLessThanOrEqual(1);
  },
);

it("Jump to latest tapped during an iOS momentum tail reaches the end once the tail stops", async () => {
  const { h, follow, virtualizer } = await mount(3_215, mixed, { ios: true });
  await settle(h);
  // A fling up: the finger moves the pane, lifts, and momentum carries on.
  h.touchDown(500);
  h.touchMove(100);
  await frames(h);
  h.touchUp();
  await momentum(h, [400, 400, 400, 400]);
  expect(follow().following).toBe(false);
  // The tap on Jump to latest lands outside the pane, mid-momentum.
  const jump = document.body.appendChild(document.createElement("button"));
  fireEvent.touchStart(jump, { touches: [{ clientX: 0, clientY: 0 }] });
  fireEvent.touchEnd(jump, { touches: [] });
  follow().jumpToLatest();
  await momentum(h, [100, 60, 20]);
  expect(follow().following).toBe(true);
  await settle(h, 600);
  expect(follow().following).toBe(true);
  expect(h.distance()).toBeLessThanOrEqual(1);
  // The library's gesture state ends with the motion: our own writes do not keep its tail open.
  const gesture = (virtualizer() as unknown as { _iosGesture: { inMotion: () => boolean } })
    ._iosGesture;
  expect(gesture.inMotion()).toBe(false);
});

it("keeps a reader who escaped during a jump where they went", async () => {
  const { h, follow } = await mount(3_215, mixed);
  await settle(h);
  h.wheel(-h.pane().scrollTop);
  await settle(h);
  follow().jumpToLatest();
  await frames(h, 2);
  // The reader takes over mid-jump.
  h.wheel(-2_000);
  // The rows it lands on measure over two frames: with two rows of overscan, the
  // first frame's sizes bring one more row in above, which is observed in the next.
  await frames(h, 2);
  const top = h.pane().scrollTop;
  await settle(h);
  expect(follow().following).toBe(false);
  expect(Math.abs(h.pane().scrollTop - top)).toBeLessThanOrEqual(1);
});

it.each([false, true])(
  "settles at the end of rows that render 0px or shorter near the end (issue 12509, plain list: %s)",
  async (plain) => {
    // Zero-height rows (hidden wakes) and rows measured far below the estimate
    // at the end, the content that alternated a page's height in issue 12509.
    const heightOf = (index: number) => (index >= 380 ? [0, 0, 24, 0, 209][index % 5]! : 180);
    const { h, follow } = await mount(400, heightOf, { plain });
    await settle(h);
    expect(h.distance()).toBeLessThanOrEqual(1);
    const settled = h.writes().length;
    await frames(h, 60);
    expect(h.writes()).toHaveLength(settled);
    expect(follow().following).toBe(true);
  },
);

it("follows a row whose height alternates at the end with at most one write a frame, then stops", async () => {
  const { h, follow, setRowHeight } = await mount(200, () => 180);
  await settle(h);
  h.clearWrites();
  // A streaming row at the end grows and shrinks by 209px each frame.
  for (let step = 0; step < 30; step++) {
    setRowHeight(199, step % 2 === 0 ? 389 : 180);
    // oxlint-disable-next-line no-await-in-loop -- one frame after another
    await frames(h);
  }
  // One end command at a time, retargeted: never more than one write a frame.
  expect(h.writes().length).toBeLessThanOrEqual(30);
  await settle(h);
  expect(follow().following).toBe(true);
  expect(h.distance()).toBeLessThanOrEqual(1);
  const settled = h.writes().length;
  await frames(h, 60);
  expect(h.writes()).toHaveLength(settled);
});

it("does not follow an appended row when the reader escapes between its render and its commit", async () => {
  const { h, follow } = await mount(200, () => 180);
  await settle(h);
  const reading = h.viewportTop("user:m-199");
  // The reply renders while the gate is open; the wheel lands before React commits it.
  mounted!.show({
    ...mounted!.view(),
    bubbles: [...mounted!.view().bubbles, user(200)],
    duringRender: () => h.wheel(-300),
  });
  await settle(h);
  expect(follow().following).toBe(false);
  // Where the wheel took the reader, with no pin after it (rows measured above them are corrected).
  expect(h.viewportTop("user:m-199")).toBe(reading + 300);
  expect(h.distance()).toBeGreaterThan(300);
});

it("follows an appended row in the commit that renders it", async () => {
  const { h, follow } = await mount(200, () => 180);
  await settle(h);
  mounted!.show({ ...mounted!.view(), bubbles: [...mounted!.view().bubbles, user(200)] });
  // Before any frame: the layout effect pinned it through the virtualizer.
  expect(follow().following).toBe(true);
  await frames(h);
  expect(h.distance()).toBeLessThanOrEqual(1);
});

it.each([false, true])(
  "stops pinning content whose height follows the position, and follows it again once it grows (plain list: %s)",
  async (plain) => {
    let collapsed = false;
    // The last row collapses while the pane sits at its end and expands once a clamp moves it up.
    const { h, follow } = await mount(200, (index) => (index === 199 && collapsed ? 80 : 180), {
      plain,
    });
    await settle(h);
    expect(h.distance()).toBeLessThanOrEqual(1);
    const endWhenTall = h.pane().scrollTop;
    const reactingFrames = async (count: number) => {
      for (let frame = 0; frame < count; frame++) {
        collapsed = Math.abs(h.pane().scrollTop - endWhenTall) <= 1;
        // oxlint-disable-next-line no-await-in-loop -- one frame after another
        await frames(h);
      }
    };
    h.clearWrites();
    await reactingFrames(120);
    // Bounded: a few pins, then none, while the reader still follows.
    expect(h.writes().length).toBeLessThanOrEqual(12);
    const stopped = h.writes().length;
    await reactingFrames(60);
    expect(h.writes()).toHaveLength(stopped);
    expect(follow().following).toBe(true);
    // New output at another height follows again.
    collapsed = false;
    mounted!.show({ ...mounted!.view(), bubbles: [...mounted!.view().bubbles, user(200)] });
    await settle(h);
    expect(follow().following).toBe(true);
    expect(h.distance()).toBeLessThanOrEqual(1);
  },
);

it("keeps a reader who drags up between a pin's write and its scroll event where they went", async () => {
  const { h, follow, setRowHeight } = await mount(50, () => 100);
  await settle(h);
  // The last row grows; the pin writes the new end at once, its scroll event comes next frame.
  setRowHeight(49, 400);
  h.layout();
  h.deliverResize();
  const pinnedTop = h.pane().scrollTop;
  // Before that event, the finger moves the pane up.
  h.touchDown(300);
  h.touchMove(400);
  h.touchUp();
  await settle(h);
  expect(follow().following).toBe(false);
  expect(Math.abs(h.pane().scrollTop - (pinnedTop - 100))).toBeLessThanOrEqual(1);
});

it("keeps a reader who flicks down and lifts before the first scroll event following at the end", async () => {
  const { h, follow } = await mount(50, () => 100);
  await settle(h);
  h.wheel(-600);
  await settle(h);
  expect(follow().following).toBe(false);
  // The finger lifts before the pane reports any scroll; the fling carries on to the end.
  h.touchDown(500);
  h.touchMove(300);
  h.touchUp();
  await frames(h);
  h.readerScrollsTo(h.pane().scrollTop + 500);
  await settle(h);
  expect(h.distance()).toBeLessThanOrEqual(1);
  expect(follow().following).toBe(true);
});

it("does not let the library's clamped end pin pull back a reader who scrolled up", async () => {
  conversation += 1;
  const sizes = new Map<string, number>([["spacer", 300]]);
  const bubbles = Array.from({ length: 50 }, (_, index) => user(index));
  mounted = await mountTranscript(
    {
      bubbles,
      conversationId: `follow-${conversation}`,
      below: <div data-testid="spacer" />,
    },
    {
      viewport: VIEWPORT,
      heightOf: (key) => sizes.get(key) ?? (key.startsWith("user:m-") ? 180 : undefined),
    },
  );
  const { h, follow } = mounted;
  await settle(h);
  expect(h.distance()).toBeLessThanOrEqual(1);
  // Twice, the last row grows into the spacer after the list, which shrinks by as
  // much: the range does not change, so the library's end pin is clamped.
  for (let step = 1; step <= 2; step++) {
    sizes.set("user:m-49", 180 + step * 100);
    sizes.set("spacer", 300 - step * 100);
    // oxlint-disable-next-line no-await-in-loop -- one frame after another
    await frames(h);
  }
  // The reader wheels up; before its scroll event, the reply grows past the spacer.
  h.clearWrites();
  h.wheel(-200);
  const readerTop = h.pane().scrollTop;
  sizes.set("user:m-49", 680);
  sizes.set("spacer", 0);
  h.deliverResize();
  await frames(h, 5);
  expect(follow().following).toBe(false);
  expect(h.writes()).toHaveLength(0);
  expect(h.pane().scrollTop).toBe(readerTop);
});

it("lets a reader who scrolls up before a switched-to conversation's first frame stay there", async () => {
  const { h, follow } = await mount(50, () => 100);
  await settle(h);
  conversation += 1;
  const other = Array.from({ length: 50 }, (_, index) => user(index));
  mounted!.show({ ...mounted!.view(), conversationId: `follow-${conversation}`, bubbles: other });
  // The restore followed the end in its commit; the wheel lands before its first frame.
  h.wheel(-300);
  await frames(h);
  const reading = h.viewportTop("user:m-45");
  await settle(h);
  expect(follow().following).toBe(false);
  // Rows measured above the reader are corrected; the row they read stays put.
  expect(Math.abs(h.viewportTop("user:m-45") - reading)).toBeLessThanOrEqual(1);
  expect(h.distance()).toBeGreaterThan(200);
  // Away and back with no scroll since: the place they went is what returns.
  const there = mounted!.view();
  mounted!.show({ ...there, conversationId: `${there.conversationId}-away` });
  await settle(h);
  mounted!.show(there);
  await settle(h);
  expect(follow().following).toBe(false);
  expect(Math.abs(h.viewportTop("user:m-45") - reading)).toBeLessThanOrEqual(1);
});

it("returns a reader who escaped a few pixels from the end to a conversation still escaped", async () => {
  const { h, follow } = await mount(50, () => 100);
  await settle(h);
  const home = mounted!.view();
  h.wheel(-5);
  await settle(h);
  expect(follow().following).toBe(false);
  mounted!.show({ ...home, conversationId: `${home.conversationId}-away` });
  await settle(h);
  mounted!.show(home);
  await settle(h);
  expect(follow().following).toBe(false);
  expect(h.distance()).toBeGreaterThan(1);
});
