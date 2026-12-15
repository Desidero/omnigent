import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Conversation, ConversationContent } from "@/components/ai-elements/conversation";
import { type ScrollHarness, createScrollHarness } from "./testing/scrollHarness";
import type { ConversationScroller, TranscriptFollow } from "./transcriptFollow";

const VIEWPORT = 500;
let harness: ScrollHarness | null = null;

afterEach(() => {
  cleanup();
  harness?.dispose();
  harness = null;
});

type Blocks = [id: string, height: number][];

function mount(initial: Blocks, options: { ios?: boolean } = {}) {
  const heights = new Map<string, number>();
  const h = createScrollHarness({
    viewport: VIEWPORT,
    ios: options.ios,
    heightOf: (key) => heights.get(key),
  });
  harness = h;
  let setBlocks: (blocks: Blocks) => void = () => {};
  let scroller: ConversationScroller | null = null;
  // Runs once inside the next render, after React rendered and before it commits.
  let inRender: (() => void) | null = null;
  function Content() {
    const [blocks, set] = useState(initial);
    const run = inRender;
    inRender = null;
    run?.();
    setBlocks = (next) => {
      for (const [id, height] of next) heights.set(id, height);
      set(next);
    };
    return blocks.map(([id]) => <div key={id} data-testid={id} />);
  }
  for (const [id, height] of initial) heights.set(id, height);
  render(
    <Conversation onScroller={(next) => (scroller = next)}>
      <ConversationContent>
        <Content />
      </ConversationContent>
    </Conversation>,
  );
  h.frame(2);
  const follow = () => scroller!.follow;
  /** Render these blocks, and let the commit's mutation records run; `during` runs before the commit. */
  const show = async (blocks: Blocks, during?: () => void) => {
    await act(async () => {
      setBlocks(blocks);
      during?.();
    });
  };
  /** Render these blocks, running `between` after the render and before its commit. */
  const showWith = async (blocks: Blocks, between: () => void) => {
    inRender = between;
    await show(blocks);
  };
  const grow = (id: string, height: number) => h.setHeight(id, height);
  return { h, follow, show, showWith, grow };
}

const atEnd = () => expect(harness!.distance()).toBeLessThanOrEqual(1);

/** A reader who wheeled this far up from the end of 3,000px of content. */
function escapedAt(distanceFromEnd: number, options?: { ios?: boolean }) {
  const mounted = mount([["a", 3_000]], options);
  const { h } = mounted;
  h.wheel(-distanceFromEnd);
  h.frame();
  expect(mounted.follow().following).toBe(false);
  return mounted;
}

describe("following", () => {
  it("starts at the end and follows growth", () => {
    const { h, follow, grow } = mount([["a", 2_000]]);
    atEnd();
    expect(follow().following).toBe(true);
    grow("a", 2_400);
    h.frame();
    atEnd();
  });

  it("pins a row a commit renders at the end before the frame it lands in paints", async () => {
    const { h, show } = mount([["a", 2_000]]);
    h.clearWrites();
    // An approval card arrives after the list.
    await show([
      ["a", 2_000],
      ["card", 300],
    ]);
    // Resize observations run after layout and before paint.
    h.deliverResize();
    atEnd();
    expect(h.writes()).toHaveLength(1);
  });

  it("escapes on a finger moving down the pane, at its scroll event, before that frame's pins", () => {
    const { h, follow, grow } = mount([["a", 3_000]]);
    grow("a", 3_400);
    h.touchDown(200);
    h.touchMove(400);
    h.frame();
    expect(follow().following).toBe(false);
    const top = h.pane().scrollTop;
    expect(top).toBe(2_300);
    h.touchUp();
    grow("a", 3_800);
    h.frame(3);
    expect(h.pane().scrollTop).toBe(top);
  });

  it.each<[string, (h: ScrollHarness, follow: TranscriptFollow) => void]>([
    ["a wheel up", (h) => h.wheel(-100)],
    ["Page Up in the pane", (h) => h.key("PageUp", { scrollBy: -400 })],
    ["Arrow Up in the pane", (h) => h.key("ArrowUp", { scrollBy: -40 })],
    ["Shift+Space in the pane", (h) => h.key(" ", { shiftKey: true, scrollBy: -400 })],
    ["Home in the pane", (h) => h.key("Home", { scrollBy: -5_000 })],
    ["the app's scrollbar thumb dragged up", (h, follow) => h.thumbDrag(-300, follow.thumbDrag)],
  ])("escapes on %s, before its scroll event", (_name, gesture) => {
    const { h, follow, grow } = mount([["a", 3_000]]);
    gesture(h, follow());
    expect(follow().following).toBe(false);
    h.frame();
    const top = h.pane().scrollTop;
    grow("a", 3_400);
    h.frame(3);
    expect(h.pane().scrollTop).toBe(top);
  });

  it.each<[string, (h: ScrollHarness) => void]>([
    ["a tap that drifts", (h) => h.touchMove(306, { scrolls: false })],
    [
      "a sideways swipe on a wide block",
      (h) => h.touchMove(315, { clientX: -120, scrolls: false }),
    ],
  ])("keeps following through %s", (_name, move) => {
    const { h, follow } = mount([["a", 3_000]]);
    h.touchDown(300);
    move(h);
    h.touchUp();
    h.frame();
    expect(follow().following).toBe(true);
  });

  it("ignores a key a widget in the pane handles", () => {
    const { h, follow } = mount([["a", 3_000]]);
    const widget = document.createElement("div");
    widget.tabIndex = 0;
    widget.addEventListener("keydown", (event) => event.preventDefault());
    h.pane().firstElementChild!.append(widget);
    h.key("ArrowUp", { target: widget });
    expect(follow().following).toBe(true);
  });

  it("neither escapes nor pins while the app freezes the pane (a drawer drag)", () => {
    const { h, follow, grow } = mount([["a", 3_000]]);
    const release = follow().suspend();
    const frozen = h.pane().scrollTop;
    grow("a", 3_300);
    h.frame();
    expect(h.distance()).toBe(300);
    // Moves during the freeze are the app's: its offset written back over a late scroll.
    act(() => {
      h.pane().scrollTop = frozen - 200;
    });
    h.frame();
    act(() => {
      h.pane().scrollTop = frozen;
    });
    h.frame();
    expect(follow().following).toBe(true);
    act(() => release());
    atEnd();
  });

  it("drops a pending virtualizer scroll and ignores a moving finger while frozen", () => {
    const { h, follow } = mount([["a", 3_000]], { ios: true });
    const cancelScroll = vi.fn();
    follow().registerVirtualizer({ scrollToEnd: vi.fn(), cancelScroll, setGate: vi.fn() });
    h.touchDown(300);
    cancelScroll.mockClear();
    const release = follow().suspend();
    expect(cancelScroll).toHaveBeenCalled();
    // A touch from before the freeze keeps moving; the drawer has it, not the pane.
    h.touchMove(500, { scrolls: false });
    h.touchUp();
    act(() => release());
    expect(follow().following).toBe(true);
  });

  it("treats a clamp as layout when a wheel down lands before its scroll event", async () => {
    const { h, follow, show, grow } = mount([
      ["a", 3_000],
      ["tail", 300],
    ]);
    await show([["a", 3_000]]);
    grow("a", 3_300);
    h.wheel(100);
    h.frame(2);
    expect(follow().following).toBe(true);
    atEnd();
  });

  it("treats a clamp as layout when a finger lands before its scroll event", async () => {
    const { h, follow, show, grow } = mount(
      [
        ["a", 3_000],
        ["tail", 300],
      ],
      { ios: true },
    );
    await show([["a", 3_000]]);
    h.touchDown(300);
    grow("a", 3_300);
    h.frame(2);
    h.touchUp();
    expect(follow().following).toBe(true);
    atEnd();
  });

  it("forgets the reader's upward gesture on Jump to latest", async () => {
    const { h, follow, show, grow } = mount([
      ["a", 3_000],
      ["tail", 300],
    ]);
    h.wheel(-200);
    h.frame();
    act(() => follow().jumpToLatest());
    atEnd();
    // Still inside the wheel's quiet time, a block at the end collapses, and the
    // content above regrows before that clamp's scroll event arrives.
    await show([["a", 3_000]]);
    grow("a", 3_300);
    h.frame(2);
    expect(follow().following).toBe(true);
    atEnd();
  });

  it("follows a block at the end that flickers off and on twice", async () => {
    const { h, follow, show } = mount([
      ["a", 3_000],
      ["tail", 300],
    ]);
    for (let round = 0; round < 2; round++) {
      // 150 ms on.
      h.frame(9);
      // oxlint-disable-next-line no-await-in-loop -- one commit after another
      await show([["a", 3_000]]);
      h.frame();
      // 150 ms on.
      h.frame(9);
      // oxlint-disable-next-line no-await-in-loop -- one commit after another
      await show([
        ["a", 3_000],
        ["tail", 300],
      ]);
      h.frame(2);
    }
    expect(follow().following).toBe(true);
    atEnd();
  });

  it("counts a shrink the virtualizer wrote ahead of its layout once, across another resize report", () => {
    const { h, follow, grow } = mount([
      ["a", 3_000],
      ["tail", 300],
    ]);
    const controller = follow() as unknown as { onResize: () => void };
    for (let round = 0; round < 2; round++) {
      // The virtualizer moves the pane up to the shrunk end before the shrink is laid out.
      act(() => {
        h.pane().scrollTop -= 100;
        follow().virtualizerWrote();
      });
      h.dispatchScroll();
      // A report whose sizes leave the range as it was (a width change).
      act(() => controller.onResize());
      grow("tail", 200);
      h.deliverResize();
      h.frame(2);
      grow("tail", 300);
      h.frame(3);
    }
    expect(follow().getState().looping).toBe(false);
    expect(follow().following).toBe(true);
    atEnd();
  });

  it("follows a block at the end that flickers three times quickly, once it stays", async () => {
    const { h, follow, show } = mount([
      ["a", 3_000],
      ["tail", 300],
    ]);
    for (let round = 0; round < 3; round++) {
      h.frame(9);
      // oxlint-disable-next-line no-await-in-loop -- one commit after another
      await show([["a", 3_000]]);
      h.frame();
      h.frame(9);
      // oxlint-disable-next-line no-await-in-loop -- one commit after another
      await show([
        ["a", 3_000],
        ["tail", 300],
      ]);
      h.frame(2);
    }
    // The third quick collapse held pins.
    expect(follow().getState().looping).toBe(true);
    // The block stays.
    h.frame(40);
    expect(follow().following).toBe(true);
    atEnd();
    // Ten seconds on, it collapses and comes back once more: a separate change.
    act(() => vi.advanceTimersByTime(10_000));
    await show([["a", 3_000]]);
    h.frame();
    await show([
      ["a", 3_000],
      ["tail", 300],
    ]);
    h.frame(2);
    expect(follow().getState().looping).toBe(false);
    atEnd();
  });

  it("follows a card at the end that collapses three times, seconds apart", async () => {
    const { h, follow, show } = mount([
      ["a", 3_000],
      ["card", 300],
    ]);
    for (let round = 0; round < 3; round++) {
      // oxlint-disable-next-line no-await-in-loop -- one commit after another
      await show([["a", 3_000]]);
      h.frame();
      act(() => vi.advanceTimersByTime(10_000));
      // oxlint-disable-next-line no-await-in-loop -- one commit after another
      await show([
        ["a", 3_000],
        ["card", 300],
      ]);
      h.frame(2);
      act(() => vi.advanceTimersByTime(10_000));
    }
    expect(follow().following).toBe(true);
    atEnd();
  });

  it("follows growth back to a height that looped once the content moved on", async () => {
    const { h, follow, show, grow } = mount([
      ["a", 3_000],
      ["tail", 300],
    ]);
    // Twice, a block at the end collapses and the browser clamps the pane.
    for (let round = 0; round < 2; round++) {
      // oxlint-disable-next-line no-await-in-loop -- one commit after another
      await show([["a", 3_000]]);
      h.frame();
      // oxlint-disable-next-line no-await-in-loop -- one commit after another
      await show([
        ["a", 3_000],
        ["tail", 300],
      ]);
      h.frame();
    }
    await show([["a", 3_000]]);
    h.frame();
    grow("a", 3_050);
    h.frame(2);
    atEnd();
    await show([
      ["a", 3_050],
      ["tail", 250],
    ]);
    h.frame(2);
    expect(follow().following).toBe(true);
    atEnd();
  });

  it("ignores a zoom (Ctrl+wheel or a trackpad pinch)", () => {
    const { h, follow } = mount([["a", 3_000]]);
    act(() => {
      fireEvent.wheel(h.pane(), { deltaY: -100, ctrlKey: true });
    });
    expect(follow().following).toBe(true);
  });

  it("escapes on a key on the page after a click in the pane", () => {
    const { h, follow } = mount([["a", 3_000]]);
    fireEvent.pointerDown(h.pane().firstElementChild!);
    fireEvent.pointerUp(h.pane().firstElementChild!);
    h.key("PageUp", { target: document.body, scrollBy: -400 });
    expect(follow().following).toBe(false);
  });

  it("ignores keys typed into an editable field", () => {
    const { h, follow } = mount([["a", 3_000]]);
    const input = document.createElement("textarea");
    h.pane().firstElementChild!.append(input);
    h.key("ArrowUp", { target: input });
    expect(follow().following).toBe(true);
  });

  it("does not escape when a nested scroller takes the wheel", () => {
    const { h, follow } = mount([["a", 3_000]]);
    const nested = h.pane().querySelector<HTMLElement>('[data-testid="a"]')!;
    nested.style.overflowY = "auto";
    // Its own range: a code block scrolled partway.
    Object.defineProperty(nested, "scrollTop", { configurable: true, value: 200 });
    h.wheel(-100, nested);
    // The wheel scrolled the block, not the pane.
    h.readerScrollsTo(h.pane().scrollTop + 100);
    h.frame();
    expect(follow().following).toBe(true);
  });

  it("escapes when native find moves the pane up without input", () => {
    const { h, follow, grow } = mount([["a", 3_000]]);
    h.readerScrollsTo(800);
    h.frame();
    expect(follow().following).toBe(false);
    grow("a", 3_200);
    h.frame(3);
    expect(h.pane().scrollTop).toBe(800);
  });

  it("escapes on a move up without input after content changed in place", async () => {
    const { h, follow } = mount([["a", 3_000]]);
    // A relative timestamp re-renders: the content changes, its height does not.
    await act(async () => {
      h.pane().querySelector('[data-testid="a"]')!.textContent = "2 minutes ago";
    });
    h.readerScrollsTo(800);
    h.frame();
    expect(follow().following).toBe(false);
  });

  it("stays on the end through iOS's rubber band at the bottom", () => {
    const { h, follow, grow } = mount([["a", 3_000]], { ios: true });
    h.touchDown(400);
    h.touchMove(300);
    h.bounce(40);
    h.frame();
    h.bounce(0);
    h.frame();
    h.touchUp();
    h.frame();
    expect(follow().following).toBe(true);
    grow("a", 3_300);
    h.frame();
    atEnd();
  });

  it.each<[string, (h: ScrollHarness) => void]>([
    ["no input", () => {}],
    ["a wheel down at the end", (h) => h.wheel(100)],
    ["a resting finger", (h) => h.touchDown(300)],
  ])(
    "treats a shrink that clamps the pane as layout, not the reader, under %s",
    async (_name, input) => {
      const { h, follow, show, grow } = mount([
        ["a", 3_000],
        ["tail", 300],
      ]);
      input(h);
      // A block at the end collapses, and the browser clamps the pane up; the
      // content above regrows before that clamp's scroll event arrives.
      await show([["a", 3_000]]);
      grow("a", 3_300);
      h.frame(2);
      expect(follow().following).toBe(true);
      // A finger down holds the pin until it lifts.
      h.touchUp();
      atEnd();
    },
  );
});

describe("escaped", () => {
  it("follows again on a wheel to the end right after a shrink no observer has reported", () => {
    const { h, follow, grow } = escapedAt(300);
    grow("a", 2_900);
    h.wheel(200);
    h.frame();
    expect(follow().following).toBe(true);
  });

  it("follows again on a wheel to the end after a shrink that did not clamp the reader", () => {
    const { h, follow, grow } = escapedAt(800);
    grow("a", 2_900);
    h.frame(2);
    expect(follow().following).toBe(false);
    act(() => vi.advanceTimersByTime(200));
    h.wheel(h.distance());
    h.frame();
    expect(follow().following).toBe(true);
    grow("a", 3_200);
    h.frame(2);
    atEnd();
  });

  it("does not follow again on a shrink within 70px of the end", () => {
    const { h, follow, grow } = escapedAt(60);
    grow("a", 2_990);
    h.frame(2);
    grow("a", 3_400);
    h.frame(3);
    expect(follow().following).toBe(false);
    expect(h.pane().scrollTop).toBe(2_440);
  });

  it("stays escaped when a shrink clamps a reader who scrolled partway back down", () => {
    const { h, follow, grow } = escapedAt(300);
    h.wheel(250);
    h.frame();
    // 50px short; a fold below shrinks the content by 60px and clamps the pane to the end.
    grow("a", 2_940);
    h.frame(2);
    atEnd();
    expect(follow().following).toBe(false);
    grow("a", 3_300);
    h.frame(3);
    expect(h.distance()).toBe(360);
  });

  it("stays escaped when a shrink clamps a reader mid-wheel, before its scroll event", () => {
    const { h, follow, grow } = escapedAt(300);
    // Still 50px short when the content shrinks by 60px under the wheel's scroll.
    h.wheel(250);
    grow("a", 2_940);
    h.frame(2);
    atEnd();
    expect(follow().following).toBe(false);
    grow("a", 3_300);
    h.frame(3);
    expect(h.distance()).toBe(360);
  });

  it("follows again on downward input at an end the pane was clamped to", () => {
    const { h, follow, grow } = escapedAt(50);
    grow("a", 2_900);
    h.frame(2);
    atEnd();
    // At the end already: the wheel produces no scroll event.
    h.wheel(100);
    expect(follow().following).toBe(true);
    grow("a", 3_300);
    h.frame();
    atEnd();
  });

  it("follows again on reaching the end with downward input", () => {
    const { h, follow, grow } = escapedAt(300);
    h.wheel(300);
    h.frame();
    expect(follow().following).toBe(true);
    grow("a", 3_300);
    h.frame();
    atEnd();
  });

  it("follows again on a send whose message renders in the same commit", async () => {
    const { h, follow, show } = escapedAt(800);
    await show(
      [
        ["a", 3_000],
        ["sent", 120],
      ],
      () => follow().onSend(),
    );
    // Following before the row rendered, so its resize is pinned before paint.
    expect(follow().following).toBe(true);
    h.deliverResize();
    atEnd();
    expect(follow().following).toBe(true);
  });

  it("follows again at once on Jump to latest", () => {
    const { h, follow, grow } = escapedAt(800);
    expect(follow().getSnapshot().showJumpToLatest).toBe(true);
    act(() => follow().jumpToLatest());
    atEnd();
    expect(follow().getSnapshot()).toEqual({ following: true, showJumpToLatest: false });
    grow("a", 3_300);
    h.frame();
    atEnd();
  });

  it("does not pin when the reader escapes between a render and its commit", async () => {
    const { h, follow, showWith } = mount([["a", 3_000]]);
    // The wheel lands while the reply's commit is pending.
    await showWith(
      [
        ["a", 3_000],
        ["reply", 400],
      ],
      () => {
        expect(h.pane().querySelector('[data-testid="reply"]')).toBeNull();
        h.wheel(-200);
      },
    );
    h.frame(2);
    expect(follow().following).toBe(false);
    expect(h.distance()).toBe(600);
  });
});

describe("pins that wait", () => {
  it("follows an approval card under a resting finger, which a write does not stop (iOS)", async () => {
    const { h, follow, show } = mount([["a", 3_000]], { ios: true });
    h.touchDown(300);
    h.clearWrites();
    await show([
      ["a", 3_000],
      ["approval", 260],
    ]);
    h.frame();
    expect(h.writes()).toEqual([{ top: 2_760, duringTouch: true }]);
    h.touchUp();
    expect(follow().following).toBe(true);
    atEnd();
  });

  it("waits for a selection drag to end", () => {
    const { h, follow, grow } = mount([["a", 3_000]]);
    h.select();
    h.clearWrites();
    grow("a", 3_200);
    h.frame(2);
    expect(h.writes()).toEqual([]);
    expect(follow().following).toBe(true);
    h.unselect();
    atEnd();
  });

  it("drops a pending virtualizer scroll when a selection drag starts", () => {
    const { h, follow } = mount([["a", 3_000]]);
    const cancelScroll = vi.fn();
    follow().registerVirtualizer({ scrollToEnd: vi.fn(), cancelScroll, setGate: vi.fn() });
    h.select();
    expect(cancelScroll).toHaveBeenCalled();
    h.unselect();
  });

  it("keeps the end in the same task when the composer grows while following", () => {
    const { h, follow } = mount([["a", 3_000]]);
    h.setViewport(420);
    follow().pinNow();
    atEnd();
  });

  it("leaves an escaped reader alone when the composer grows", () => {
    const { h, follow } = mount([["a", 3_000]]);
    h.wheel(-300);
    h.frame();
    h.clearWrites();
    h.setViewport(420);
    follow().pinNow();
    h.frame(2);
    expect(h.writes()).toEqual([]);
  });
});

describe("gesture lifetime", () => {
  it("escapes on a move up without input right after a downward wheel at the end", () => {
    const { h, follow } = mount([["a", 3_000]]);
    // At the end already: the wheel moves nothing.
    h.wheel(100);
    // Focus moves to a link above within the gesture's quiet window.
    h.readerScrollsTo(h.pane().scrollTop - 400);
    h.frame();
    expect(follow().following).toBe(false);
  });

  it("forgets a resting finger's direction once it lifts", () => {
    const { h, follow } = escapedAt(300);
    act(() => vi.advanceTimersByTime(200));
    h.touchDown(300);
    h.touchMove(250);
    h.frame();
    // The finger rests, then lifts with no fling.
    act(() => vi.advanceTimersByTime(400));
    h.touchUp();
    act(() => vi.advanceTimersByTime(200));
    // Something else moves the pane onto the end: not the reader's return.
    h.readerScrollsTo(h.pane().scrollTop + 1_000);
    h.frame();
    atEnd();
    expect(follow().following).toBe(false);
  });

  it("does not escape on Shift with an arrow key, which extends a selection", () => {
    const { follow } = mount([["a", 3_000]]);
    harness!.key("ArrowUp", { shiftKey: true });
    harness!.key("Home", { shiftKey: true });
    expect(follow().following).toBe(true);
  });

  it("does not escape on Space that presses a button in the pane", () => {
    const { h, follow } = mount([["a", 3_000]]);
    const button = h.pane().appendChild(document.createElement("button"));
    h.key(" ", { shiftKey: true, target: button });
    expect(follow().following).toBe(true);
  });
});

describe("end commands through a virtualizer", () => {
  function withVirtualizer() {
    const mounted = mount([["a", 3_000]]);
    const settles: ((reached: boolean) => void)[] = [];
    const virtualizer = {
      scrollToEnd: vi.fn((onSettled: (reached: boolean) => void) => {
        settles.push(onSettled);
      }),
      cancelScroll: vi.fn(),
      setGate: vi.fn(),
    };
    act(() => {
      mounted.follow().registerVirtualizer(virtualizer);
    });
    mounted.h.wheel(-1_000);
    mounted.h.frame();
    expect(mounted.follow().following).toBe(false);
    return { ...mounted, virtualizer, settles };
  }

  it("reissues a command retired short of the end with no input since, at most three times", () => {
    const { follow, virtualizer, settles } = withVirtualizer();
    act(() => follow().jumpToLatest());
    expect(virtualizer.scrollToEnd).toHaveBeenCalledTimes(1);
    for (let retired = 0; retired < 5; retired++) act(() => settles.at(-1)!(false));
    expect(virtualizer.scrollToEnd).toHaveBeenCalledTimes(4);
    expect(follow().following).toBe(true);
  });

  it("stops pinning once commands keep settling short at one spot, until the range changes or Jump", () => {
    const { h, follow, virtualizer, settles, grow } = withVirtualizer();
    act(() => follow().jumpToLatest());
    for (let retired = 0; retired < 4; retired++) act(() => settles.at(-1)!(false));
    expect(virtualizer.scrollToEnd).toHaveBeenCalledTimes(4);
    // The pane going quiet would start a fresh command with a fresh budget.
    act(() => {
      h.pane().dispatchEvent(new Event("scrollend"));
    });
    h.frame(3);
    expect(virtualizer.scrollToEnd).toHaveBeenCalledTimes(4);
    expect(follow().following).toBe(true);
    // New output moves the end: pins resume.
    grow("a", 3_200);
    h.frame();
    expect(virtualizer.scrollToEnd).toHaveBeenCalledTimes(5);
    for (let retired = 0; retired < 4; retired++) act(() => settles.at(-1)!(false));
    expect(virtualizer.scrollToEnd).toHaveBeenCalledTimes(8);
    act(() => follow().jumpToLatest());
    expect(virtualizer.scrollToEnd).toHaveBeenCalledTimes(9);
  });

  it("does not reissue a command reader input cancelled", () => {
    const { h, follow, virtualizer, settles } = withVirtualizer();
    act(() => follow().jumpToLatest());
    h.key("Tab");
    expect(virtualizer.cancelScroll).toHaveBeenCalled();
    act(() => settles[0]!(false));
    expect(virtualizer.scrollToEnd).toHaveBeenCalledTimes(1);
  });

  it("does not reissue a command the app cancelled (the scrollbar thumb grabbed)", () => {
    const { follow, virtualizer, settles } = withVirtualizer();
    act(() => follow().jumpToLatest());
    act(() => follow().cancelScroll());
    act(() => settles[0]!(false));
    expect(virtualizer.scrollToEnd).toHaveBeenCalledTimes(1);
  });

  it("finishes a cancelled pin once the gesture that cancelled it is over", () => {
    const { h, follow, virtualizer } = withVirtualizer();
    act(() => follow().jumpToLatest());
    h.key("Tab");
    act(() => vi.advanceTimersByTime(200));
    expect(follow().following).toBe(true);
    expect(virtualizer.scrollToEnd).toHaveBeenCalledTimes(2);
  });
});
