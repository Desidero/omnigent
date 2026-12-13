import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { type ScrollHarness, createScrollHarness } from "@/components/chat/testing/scrollHarness";
import type { ConversationScroller } from "@/components/chat/transcriptFollow";
import { Conversation, ConversationContent } from "./conversation";

// The transcript's frame with the follow controller, over a 500px viewport and
// one content block whose height the test sets.
const viewport = 500;
let contentHeight = 3_000;
let harness: ScrollHarness;
let scroller: ConversationScroller | null = null;

beforeEach(() => {
  contentHeight = 3_000;
  harness = createScrollHarness({
    viewport,
    heightOf: (key) => (key === "content" ? contentHeight : undefined),
  });
  render(
    <Conversation onScroller={(next) => (scroller = next)}>
      <ConversationContent>
        <div data-testid="content" />
      </ConversationContent>
    </Conversation>,
  );
  harness.frame(2);
});

afterEach(() => {
  cleanup();
  harness.dispose();
  scroller = null;
});

const scrollEl = () => harness.pane();
/** The content resizes; its observations arrive with the next frame. */
const resize = (height: number) => {
  contentHeight = height;
};
const frames = (count = 6) => harness.frame(count);
const end = () => contentHeight - viewport;
/** A fixed point of the content: how far down the viewport it sits. */
const viewportYOf = (contentY: number) => contentY - scrollEl().scrollTop;
/** A drag on the pane's native scrollbar: a pointer on the pane itself, then the move. */
const nativeScrollbarTo = (top: number) => {
  fireEvent.pointerDown(scrollEl());
  harness.readerScrollsTo(top);
  fireEvent.pointerUp(scrollEl());
};

it("keeps a reader who scrolled away from following when content shrinks within reach of the end", () => {
  expect(scrollEl().scrollTop).toBeGreaterThanOrEqual(end() - 1);
  // The reader scrolls up to 60px short of the end.
  harness.wheel(-60);
  frames();
  // Nothing above the reader changes, so this point stays where the reader sees it.
  const point = scrollEl().scrollTop + viewport / 2;
  // A fold below the reader shrinks the content by 10px, then the reply grows.
  resize(2_990);
  frames();
  resize(3_400);
  frames();
  expect(Math.abs(viewportYOf(point) - viewport / 2)).toBeLessThanOrEqual(1);
});

it("lets an upward touch scroll escape while a resize is pending", () => {
  // The reply grows; before its pin, the reader drags the pane down.
  resize(3_100);
  harness.touchDown(200);
  harness.touchMove(500);
  // The touch escapes at its scroll event, which the frame runs before its resize pins.
  frames(1);
  expect(scroller!.follow.following).toBe(false);
  const point = scrollEl().scrollTop + viewport / 2;
  harness.touchUp();
  resize(3_300);
  frames();
  expect(Math.abs(viewportYOf(point) - viewport / 2)).toBeLessThanOrEqual(1);
});

it("keeps a reader who scrolled back down part of the way from following", () => {
  harness.wheel(-100);
  frames();
  // Back down 50px: still 50px short of the end.
  harness.wheel(50);
  frames();
  const point = scrollEl().scrollTop + viewport / 2;
  resize(3_400);
  frames();
  expect(Math.abs(viewportYOf(point) - viewport / 2)).toBeLessThanOrEqual(1);
});

it("lets an upward scrollbar drag escape while a resize is pending", () => {
  // The reply grows; before its pin, the reader drags the native thumb up.
  resize(3_100);
  nativeScrollbarTo(scrollEl().scrollTop - 300);
  harness.dispatchScroll();
  const point = scrollEl().scrollTop + viewport / 2;
  resize(3_300);
  frames();
  expect(Math.abs(viewportYOf(point) - viewport / 2)).toBeLessThanOrEqual(1);
});

it("lets a scrollbar drag escape after a pin whose scroll event has not arrived", () => {
  // The reply grows and a pin moves the pane to the new end; before that scroll
  // event arrives, the reader drags the thumb up, but less far than the pin moved.
  resize(3_100);
  harness.deliverResize();
  expect(scrollEl().scrollTop).toBe(end());
  nativeScrollbarTo(scrollEl().scrollTop - 50);
  harness.dispatchScroll();
  const point = scrollEl().scrollTop + viewport / 2;
  resize(3_300);
  frames();
  expect(Math.abs(viewportYOf(point) - viewport / 2)).toBeLessThanOrEqual(1);
});

it("lets a scroll up escape when the resize is delivered just after it", () => {
  // Page Up lands, then the reply's resize arrives before the scroll handler runs.
  harness.key("PageUp", { scrollBy: -300 });
  resize(3_100);
  harness.deliverResize();
  harness.dispatchScroll();
  const point = scrollEl().scrollTop + viewport / 2;
  frames();
  resize(3_300);
  frames();
  expect(Math.abs(viewportYOf(point) - viewport / 2)).toBeLessThanOrEqual(1);
});

it("lets a scroll up without input escape when no layout changed", () => {
  // Native find, or an assistive technology, moves the pane up.
  harness.readerScrollsTo(scrollEl().scrollTop - 300);
  harness.dispatchScroll();
  const point = scrollEl().scrollTop + viewport / 2;
  resize(3_300);
  frames();
  expect(Math.abs(viewportYOf(point) - viewport / 2)).toBeLessThanOrEqual(1);
});

it("follows again when the reader drags the scrollbar thumb to the end while a resize is pending", () => {
  harness.wheel(-300);
  frames();
  // The app's thumb writes scrollTop itself, then reports the drag.
  resize(3_100);
  harness.thumbDrag(end() - scrollEl().scrollTop, scroller!.follow.thumbDrag);
  frames();
  resize(3_400);
  frames();
  expect(scrollEl().scrollTop).toBeGreaterThanOrEqual(end() - 1);
});

it("follows again when the reader reaches the end with downward input while a resize is pending", () => {
  harness.wheel(-300);
  frames();
  // The reply grows and, before its observations arrive, the reader wheels to the end.
  resize(3_100);
  harness.wheel(end() - scrollEl().scrollTop);
  frames();
  resize(3_400);
  frames();
  expect(scrollEl().scrollTop).toBeGreaterThanOrEqual(end() - 1);
});

it("follows again after Jump to latest", () => {
  harness.wheel(-300);
  frames();
  act(() => scroller!.follow.jumpToLatest());
  // Following at once: the composer's synchronous pin reads this before the next frame.
  expect(scroller!.follow.following).toBe(true);
  expect(scrollEl().scrollTop).toBeGreaterThanOrEqual(end() - 1);
  resize(3_400);
  frames();
  expect(scrollEl().scrollTop).toBeGreaterThanOrEqual(end() - 1);
});

it("still follows the end after the reader returns to it", () => {
  harness.wheel(-300);
  frames();
  // Back down to the end: following resumes.
  harness.wheel(300);
  frames();
  resize(2_990);
  frames();
  resize(3_400);
  frames();
  expect(scrollEl().scrollTop).toBeGreaterThanOrEqual(end() - 1);
});
