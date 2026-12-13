// The transcript's list on real TanStack Virtual core, over the scroll harness:
// follow, Jump to latest and their pins against the library's own measuring,
// corrections and iOS holds.

import { act, cleanup, fireEvent, render } from "@testing-library/react";
import type * as ReactVirtualModule from "@tanstack/react-virtual";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { Conversation, ConversationContent } from "@/components/ai-elements/conversation";
import type { Bubble } from "@/lib/renderItems";
import { useChatStore } from "@/store/chatStore";
import type * as ChatBubblePartsModule from "./chatBubbleParts";
import { type ScrollHarness, createScrollHarness } from "./testing/scrollHarness";
import { VirtualBubbleList } from "./Transcript";
import type { ConversationScroller } from "./transcriptFollow";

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

let harness: ScrollHarness | null = null;
let scroller: ConversationScroller | null = null;

afterEach(() => {
  cleanup();
  harness?.dispose();
  harness = null;
  scroller = null;
});

const user = (index: number): Bubble => ({
  kind: "user",
  itemId: `m-${index}`,
  content: [{ type: "input_text", text: `message ${index}` }],
});
const indexOf = (key: string) => Number(key.replace("user:m-", ""));

function Chat({ bubbles, plain = false }: { bubbles: Bubble[]; plain?: boolean }) {
  const [current, setCurrent] = useState<ConversationScroller | null>(null);
  scroller = current;
  return (
    <Conversation onScroller={setCurrent}>
      <ConversationContent>
        {current && (
          <VirtualBubbleList
            bubbles={bubbles}
            scrollEl={current.el}
            lastAssistantIndex={-1}
            showsWorking={false}
            sessionIdle
            conversationId={`follow-${conversation}`}
            hasTasks={false}
            loadingMoreHistory={false}
            disableVirtualization={plain}
            onGeometryChange={() => {}}
          />
        )}
      </ConversationContent>
    </Conversation>
  );
}

/** Mount `count` rows whose real heights come from `heightOf(index)`. */
async function mount(
  count: number,
  heightOf: (index: number) => number,
  { ios = false, plain = false }: { ios?: boolean; plain?: boolean } = {},
) {
  conversation += 1;
  useChatStore.setState({ conversationId: `follow-${conversation}` });
  const heights = new Map<number, number>();
  harness = createScrollHarness({
    viewport: VIEWPORT,
    ios,
    heightOf: (key) =>
      key.startsWith("user:m-") ? (heights.get(indexOf(key)) ?? heightOf(indexOf(key))) : undefined,
  });
  const h = harness;
  const bubbles = Array.from({ length: count }, (_, index) => user(index));
  const view = render(<Chat bubbles={bubbles} plain={plain} />);
  await frames(h, 4);
  return {
    h,
    follow: () => scroller!.follow,
    virtualizer: () => virtualizerState.current as RealVirtualizer,
    setRowHeight: (index: number, height: number) => heights.set(index, height),
    rerender: (next: Bubble[]) => view.rerender(<Chat bubbles={next} plain={plain} />),
    bubbles,
  };
}

/** Frames, each followed by its microtasks (a settled command reports in one). */
async function frames(h: ScrollHarness, count = 1) {
  for (let frame = 0; frame < count; frame++) {
    h.frame();
    // oxlint-disable-next-line no-await-in-loop -- one frame after another
    await act(async () => {});
  }
}

/** Frames until the pane's writes stop for 20 frames, up to `limit`. */
async function settle(h: ScrollHarness, limit = 400) {
  let quiet = 0;
  for (let frame = 0; frame < limit && quiet < 20; frame++) {
    const before = h.writes().length;
    // oxlint-disable-next-line no-await-in-loop -- one frame after another
    await frames(h);
    quiet = h.writes().length === before ? quiet + 1 : 0;
  }
}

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
  await frames(h);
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
