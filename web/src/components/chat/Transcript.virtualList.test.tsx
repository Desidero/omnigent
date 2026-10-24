import { measureElement, useVirtualizer } from "@tanstack/react-virtual";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import userEvent from "@testing-library/user-event";
import type { Bubble } from "@/lib/renderItems";
import { Conversation, ConversationContent } from "@/components/ai-elements/conversation";
import { useChatStore } from "@/store/chatStore";
import type * as StickToBottomModule from "use-stick-to-bottom";
import {
  isNativeFindShortcut,
  type TranscriptGeometry,
  VirtualBubbleList,
  visibleTranscriptBubbles,
} from "./Transcript";

const scrollContext = vi.hoisted(() => ({
  current: null as null | {
    state: { isAtBottom: boolean; escapedFromLock: boolean; scrollTop: number };
    stopScroll: () => void;
    scrollToBottom: () => void;
  },
}));
vi.mock("use-stick-to-bottom", async (importOriginal) => {
  const original = await importOriginal<typeof StickToBottomModule>();
  return {
    ...original,
    useStickToBottomContext: () => scrollContext.current ?? original.useStickToBottomContext(),
  };
});

afterEach(() => {
  cleanup();
  scrollContext.current = null;
});

const bubble: Extract<Bubble, { kind: "user" }> = {
  kind: "user",
  itemId: "user-1",
  content: [{ type: "input_text", text: "hello" }],
};

const assistantBubble: Extract<Bubble, { kind: "assistant" }> = {
  kind: "assistant",
  responseId: "response-1",
  stableId: "response-1",
  lifecycle: "completed",
  error: null,
  items: [{ kind: "text", itemId: "assistant-1", text: "hello back", final: true }],
};

it("omits hidden sub-agent wakes from visible row geometry", () => {
  const wake: Bubble = {
    kind: "user",
    itemId: "wake",
    content: [
      {
        type: "input_text",
        text: "[System: sub-agent Dewey finished (completed) \u2014 1 result waiting in inbox. Call sys_read_inbox to collect.]",
      },
    ],
  };
  const timer: Bubble = {
    kind: "user",
    itemId: "timer",
    content: [{ type: "input_text", text: "[System: timer reminder fired]" }],
  };
  const bubbles = [assistantBubble, wake, timer, bubble];
  const visible = visibleTranscriptBubbles(bubbles);

  expect(visible).toEqual([assistantBubble, timer, bubble]);
  const malformed: Bubble = {
    kind: "user",
    itemId: "malformed",
    content: [{ type: "input_text", text: null as unknown as string }],
  };
  expect(visibleTranscriptBubbles([malformed, wake])).toEqual([malformed]);
  const wakeWithBody: Bubble = {
    ...wake,
    itemId: "wake-with-body",
    content: [...wake.content, { type: "input_text", text: "\nOther context" }],
  };
  expect(visibleTranscriptBubbles([wakeWithBody])).toEqual([wakeWithBody]);
  expect(visibleTranscriptBubbles(visible)).toBe(visible);
  render(list(false, document.createElement("div"), vi.fn(), false, visible));
  expect(vi.mocked(useVirtualizer).mock.lastCall?.[0].count).toBe(3);
});

it("drops messages from other sessions only when they are hidden", () => {
  const peer: Bubble = {
    kind: "user",
    itemId: "peer",
    content: [{ type: "input_text", text: "[Message from session s_src]\nreport" }],
  };
  const bubbles = [bubble, peer, assistantBubble];
  expect(visibleTranscriptBubbles(bubbles)).toBe(bubbles);
  expect(visibleTranscriptBubbles(bubbles, true)).toEqual([bubble, assistantBubble]);
});

function list(
  hasTasks: boolean,
  scrollEl: HTMLElement,
  onGeometryChange: (geometry: TranscriptGeometry) => void = vi.fn(),
  disableVirtualization = false,
  bubbles: Bubble[] = [bubble],
  conversationId?: string,
  loadingMoreHistory = false,
) {
  return (
    <Conversation>
      <ConversationContent>
        <VirtualBubbleList
          bubbles={bubbles}
          scrollEl={scrollEl}
          lastAssistantIndex={-1}
          showsWorking={false}
          sessionIdle
          conversationId={conversationId}
          hasTasks={hasTasks}
          loadingMoreHistory={loadingMoreHistory}
          disableVirtualization={disableVirtualization}
          onGeometryChange={onGeometryChange}
        />
      </ConversationContent>
    </Conversation>
  );
}

it.each([false, true])(
  "keeps getItemKey stable for text-only updates (virtualization disabled: %s)",
  (disableVirtualization) => {
    const scrollEl = document.createElement("div");
    const onGeometryChange = vi.fn();
    const view = render(
      list(false, scrollEl, onGeometryChange, disableVirtualization, [bubble, assistantBubble]),
    );
    const getItemKey = vi.mocked(useVirtualizer).mock.lastCall![0].getItemKey!;
    const updated: Bubble = {
      ...assistantBubble,
      items: [{ kind: "text", itemId: "assistant-1", text: "hello back again", final: false }],
    };

    view.rerender(
      list(false, scrollEl, onGeometryChange, disableVirtualization, [bubble, updated]),
    );

    expect(vi.mocked(useVirtualizer).mock.lastCall![0].getItemKey).toBe(getItemKey);
    expect([getItemKey(0), getItemKey(1)]).toEqual(["user:user-1", "assistant:response-1"]);
  },
);

it("invalidates getItemKey for prepends, appends, and middle reorders", () => {
  const scrollEl = document.createElement("div");
  const onGeometryChange = vi.fn();
  const middle = { ...bubble, itemId: "middle" };
  const end = { ...bubble, itemId: "end" };
  const view = render(list(false, scrollEl, onGeometryChange, false, [bubble, assistantBubble]));
  let getItemKey = vi.mocked(useVirtualizer).mock.lastCall![0].getItemKey!;

  for (const [bubbles, keys] of [
    [
      [middle, bubble, assistantBubble],
      ["user:middle", "user:user-1", "assistant:response-1"],
    ],
    [
      [middle, bubble, assistantBubble, end],
      ["user:middle", "user:user-1", "assistant:response-1", "user:end"],
    ],
    [
      [middle, assistantBubble, bubble, end],
      ["user:middle", "assistant:response-1", "user:user-1", "user:end"],
    ],
    [[middle], ["user:middle"]],
    [[], []],
  ] as const) {
    view.rerender(list(false, scrollEl, onGeometryChange, false, [...bubbles]));
    const next = vi.mocked(useVirtualizer).mock.lastCall![0].getItemKey!;
    expect(next).not.toBe(getItemKey);
    expect(bubbles.map((_, index) => next(index))).toEqual(keys);
    getItemKey = next;
  }
});

function messageList(bubbles: Bubble[], showsWorking: boolean, sessionIdle: boolean) {
  return (
    <Conversation>
      <ConversationContent>
        <VirtualBubbleList
          bubbles={bubbles}
          scrollEl={null}
          lastAssistantIndex={bubbles.findLastIndex((item) => item.kind === "assistant")}
          showsWorking={showsWorking}
          sessionIdle={sessionIdle}
          conversationId="conv-1"
          hasTasks={false}
          loadingMoreHistory={false}
          disableVirtualization
          onGeometryChange={vi.fn()}
        />
      </ConversationContent>
    </Conversation>
  );
}

function actionFooter(button: HTMLElement): HTMLElement {
  return button.parentElement!.parentElement!;
}

it("remeasures scrollMargin when task padding changes without changing bubbles", async () => {
  const scrollEl = document.createElement("div");
  Object.defineProperties(scrollEl, {
    scrollTop: { configurable: true, writable: true, value: 0 },
    clientHeight: { configurable: true, value: 500 },
    scrollHeight: { configurable: true, value: 1_000 },
  });
  scrollEl.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;

  const bubbles = ["user-0", "user-1", "user-2"].map((itemId) => ({ ...bubble, itemId }));
  // Mount only the middle row, at the library's offsets: 200px rows `gap` apart after `scrollMargin`.
  const passThrough = vi.mocked(useVirtualizer).getMockImplementation()!;
  vi.mocked(useVirtualizer).mockImplementation((options) => {
    const start = options.scrollMargin! + 200 + options.gap!;
    const row = {
      index: 1,
      key: options.getItemKey!(1),
      start,
      size: 200,
      end: start + 200,
      lane: 0,
    };
    const totalSize = 3 * 200 + 2 * options.gap!;
    return {
      ...passThrough(options),
      getVirtualItems: () => [row],
      getTotalSize: () => totalSize,
    } as never;
  });
  try {
    const view = render(list(false, scrollEl, vi.fn(), false, bubbles));
    const row = view.container.querySelector<HTMLElement>('[data-index="1"]')!;
    expect(row).toHaveAttribute("data-bubble-key", "user:user-1");
    const wrapper = row.parentElement!;
    expect(wrapper).toHaveStyle("padding-top: 216px; padding-bottom: 216px");
    wrapper.getBoundingClientRect = () => ({ top: 64 }) as DOMRect;

    view.rerender(list(true, scrollEl, vi.fn(), false, bubbles));

    await waitFor(() => expect(vi.mocked(useVirtualizer).mock.lastCall?.[0].scrollMargin).toBe(64));
    expect(wrapper).toHaveStyle("padding-top: 216px; padding-bottom: 216px");
  } finally {
    vi.mocked(useVirtualizer).mockImplementation(passThrough);
  }
});

it("measures rows at their unrounded border-box height", () => {
  const view = render(list(false, document.createElement("div")));
  const row = view.container.querySelector<HTMLElement>('[data-index="0"]')!;
  const measure = vi.mocked(useVirtualizer).mock.lastCall![0].measureElement!;
  const entry = { borderBoxSize: [{ blockSize: 58.796875, inlineSize: 600 }] };
  const instance = {
    options: { getItemKey: () => "user:user-1", horizontal: false },
    indexFromElement: () => 0,
    itemSizeCache: new Map([["user:user-1", 340.625]]),
  };

  expect(measure(row, entry as unknown as ResizeObserverEntry, instance as never)).toBe(58.796875);
  expect(measure(row, undefined, instance as never)).toBe(
    measureElement(row, undefined, instance as never),
  );

  // A first mount has no cached size; read the unrounded box, not offsetHeight.
  instance.itemSizeCache.clear();
  row.getBoundingClientRect = () => ({ height: 58.796875 }) as DOMRect;
  expect(measure(row, undefined, instance as never)).toBe(58.796875);
});

it("publishes navigation that distinguishes loaded and missing turns", async () => {
  const scrollEl = document.createElement("div");
  const onGeometryChange = vi.fn<(geometry: TranscriptGeometry) => void>();

  render(list(false, scrollEl, onGeometryChange));

  await waitFor(() => expect(onGeometryChange).toHaveBeenCalled());
  const geometry = onGeometryChange.mock.calls.at(-1)![0];
  expect(geometry.scrollToItem("user-1")).toBe(true);
  expect(geometry.scrollToItem("missing")).toBe(false);
});

it("recognizes unhandled native find keyboard shortcuts", () => {
  expect(
    isNativeFindShortcut({
      key: "f",
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      defaultPrevented: false,
    }),
  ).toBe(true);
  expect(
    isNativeFindShortcut({
      key: "f",
      metaKey: false,
      ctrlKey: true,
      altKey: false,
      defaultPrevented: false,
    }),
  ).toBe(true);
  expect(
    isNativeFindShortcut({
      key: "f",
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      defaultPrevented: true,
    }),
  ).toBe(false);
});

it("renders every bubble in normal flow after native find, keeping the selected row", () => {
  const scrollEl = document.createElement("div");
  const bubbles = [bubble, assistantBubble];
  // Mount only the reply, so turning virtualization off inserts a row before it.
  const passThrough = vi.mocked(useVirtualizer).getMockImplementation()!;
  vi.mocked(useVirtualizer).mockImplementation((options) => {
    const row = { index: 1, key: options.getItemKey!(1), start: 0, size: 200, end: 200, lane: 0 };
    return { ...passThrough(options), getVirtualItems: () => [row] } as never;
  });
  try {
    const view = render(list(false, scrollEl, vi.fn(), false, bubbles));
    expect(view.container.querySelectorAll('[data-testid="message-bubble"]')).toHaveLength(1);
    const selected = within(view.container).getByText("hello back").firstChild!;
    const selection = window.getSelection()!;
    selection.setBaseAndExtent(selected, 0, selected, 5);

    view.rerender(list(false, scrollEl, vi.fn(), true, bubbles));

    expect(view.container.querySelector("[data-index]")).toBeNull();
    expect(view.container.querySelectorAll('[data-testid="message-bubble"]')).toHaveLength(2);
    expect(within(view.container).getByText("hello back").firstChild).toBe(selected);
    expect(selection.toString()).toBe("hello");
  } finally {
    vi.mocked(useVirtualizer).mockImplementation(passThrough);
  }
});

it("keeps actions visible only on a final assistant message while idle", () => {
  const bubbles: Bubble[] = [bubble, assistantBubble, { kind: "compaction", itemId: "compact-1" }];
  const view = render(messageList(bubbles, false, true));
  const copyButtons = screen.getAllByRole("button", { name: "Copy" });

  expect(actionFooter(copyButtons[0]!)).toHaveClass("md:opacity-0");
  expect(actionFooter(copyButtons[1]!)).toHaveClass("opacity-100");
  expect(actionFooter(copyButtons[1]!)).not.toHaveClass(
    "md:opacity-0",
    "md:group-hover:opacity-100",
  );

  view.rerender(messageList(bubbles, false, false));
  expect(actionFooter(screen.getAllByRole("button", { name: "Copy" })[1]!)).toHaveClass(
    "md:opacity-0",
  );
});

it("keeps the final reply's actions hover-only while a follow-up is queued", () => {
  useChatStore.setState({
    queuedMessages: [{ queueId: "q_1", text: "and the tests?", conversationId: "conv-1" }],
  });
  try {
    render(messageList([bubble, assistantBubble], false, true));
    const replyCopy = screen.getAllByRole("button", { name: "Copy" }).at(-1)!;
    expect(actionFooter(replyCopy)).toHaveClass("md:opacity-0");
  } finally {
    useChatStore.setState({ queuedMessages: [] });
  }
});

it.each([{ requiresRetry: true }, { waitingForHost: true }])(
  "keeps the final reply's actions visible while a queued follow-up cannot send (%o)",
  (blocked) => {
    useChatStore.setState({
      queuedMessages: [
        { queueId: "q_1", text: "and the tests?", conversationId: "conv-1", ...blocked },
      ],
    });
    try {
      render(messageList([bubble, assistantBubble], false, true));
      const replyCopy = screen.getAllByRole("button", { name: "Copy" }).at(-1)!;
      expect(actionFooter(replyCopy)).toHaveClass("opacity-100");
    } finally {
      useChatStore.setState({ queuedMessages: [] });
    }
  },
);

it("keeps every action row hover-only when the final message is from the user", () => {
  render(messageList([assistantBubble, bubble], false, true));

  for (const button of screen.getAllByRole("button", { name: "Copy" })) {
    expect(actionFooter(button)).toHaveClass("md:opacity-0");
  }
});

it("toggles mobile message actions on tap and shows the latest assistant's actions by default", async () => {
  const user = userEvent.setup();
  const mediaQuery = window.matchMedia("(max-width: 1180.98px)");
  const matchMedia = vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    ...mediaQuery,
    media: query,
    matches: query === "(max-width: 1180.98px)",
  }));
  try {
    const olderReply = {
      ...assistantBubble,
      items: [
        { kind: "text" as const, itemId: "assistant-1", text: "[Details](#details)", final: true },
      ],
    };
    const latestReply = { ...assistantBubble, responseId: "response-2", stableId: "response-2" };
    const followUp = { ...bubble, itemId: "user-2" };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(messageList([bubble, olderReply, latestReply, followUp], true, false), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    const footers = screen.getAllByRole("button", { name: "Copy" }).map(actionFooter);

    expect(footers[0]).toHaveClass("invisible", "opacity-0");
    expect(footers[1]).toHaveClass("invisible", "opacity-0");
    expect(footers[2]).toHaveClass("opacity-100");
    expect(footers[2]).not.toHaveClass("invisible");
    expect(footers[3]).toHaveClass("invisible", "opacity-0");

    const olderMessage = view.container.querySelector<HTMLElement>(
      '[data-message-id="response-1"]',
    )!;
    fireEvent.click(within(olderMessage).getByRole("link", { name: "Details" }));
    expect(footers[1]).toHaveClass("invisible");
    const reveal = within(olderMessage).getByRole("button", { name: "Show message actions" });
    expect(document.getElementById(reveal.getAttribute("aria-controls")!)).toBe(footers[1]);
    reveal.focus();
    await user.keyboard("{Enter}");
    expect(reveal).toHaveAttribute("aria-expanded", "true");
    expect(footers[1]).not.toHaveClass("invisible");
    await user.click(within(olderMessage).getByRole("button", { name: "Copy" }));
    expect(footers[1]).not.toHaveClass("invisible");
    reveal.focus();
    await user.keyboard(" ");
    expect(reveal).toHaveAttribute("aria-expanded", "false");
    expect(footers[1]).toHaveClass("invisible");

    fireEvent.click(view.container.querySelector('[data-message-id="user-1"]')!);
    fireEvent.click(view.container.querySelector('[data-message-id="response-1"]')!);
    expect(footers[0]).not.toHaveClass("invisible");
    expect(footers[1]).not.toHaveClass("invisible");
    expect(footers[3]).toHaveClass("invisible");
    fireEvent.click(view.container.querySelector('[data-message-id="user-1"]')!);
    fireEvent.click(view.container.querySelector('[data-message-id="response-1"]')!);
    expect(footers[0]).toHaveClass("invisible");
    expect(footers[1]).toHaveClass("invisible");

    view.rerender(
      messageList(
        [
          bubble,
          olderReply,
          latestReply,
          followUp,
          { ...assistantBubble, responseId: "response-3", stableId: "response-3" },
        ],
        false,
        true,
      ),
    );
    const updatedFooters = screen.getAllByRole("button", { name: "Copy" }).map(actionFooter);
    expect(updatedFooters[2]).toHaveClass("invisible");
    expect(updatedFooters[4]).toHaveClass("opacity-100");
    expect(updatedFooters[4]).not.toHaveClass("invisible");
    fireEvent.click(view.container.querySelector('[data-message-id="response-3"]')!);
    expect(updatedFooters[4]).toHaveClass("invisible");
    fireEvent.click(view.container.querySelector('[data-message-id="response-3"]')!);
    expect(updatedFooters[4]).not.toHaveClass("invisible");
  } finally {
    matchMedia.mockRestore();
  }
});

const undeliveredCopy: Bubble = { ...bubble, itemId: "lost", pending: true, undelivered: true };

/** A scrolled-up pane whose stick-to-bottom lock starts as `lock`, for history-prepend holds. */
function scrolledPane(lock: { isAtBottom: boolean; escapedFromLock: boolean }) {
  const scrollEl = document.createElement("div");
  Object.defineProperties(scrollEl, {
    scrollTop: { configurable: true, writable: true, value: 100 },
    clientHeight: { configurable: true, value: 500 },
    scrollHeight: { configurable: true, value: 1_000 },
  });
  scrollEl.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
  const state = { ...lock, scrollTop: 100 };
  const stopScroll = vi.fn();
  scrollContext.current = { state, stopScroll, scrollToBottom: vi.fn() };
  const transcript = (bubbles: Bubble[], loadingMoreHistory = false) => (
    <MemoryRouter>
      {list(false, scrollEl, vi.fn(), false, bubbles, undefined, loadingMoreHistory)}
    </MemoryRouter>
  );
  return { state, stopScroll, transcript };
}

it.each([false, true])(
  "holds the visible row when a leading undelivered copy stays first (copy visible: %s)",
  (copyVisible) => {
    const pane = scrolledPane({ isAtBottom: false, escapedFromLock: true });
    const passThrough = vi.mocked(useVirtualizer).getMockImplementation()!;
    vi.mocked(useVirtualizer).mockImplementation((options) => {
      const instance = passThrough(options);
      return {
        ...instance,
        getVirtualItems: () =>
          copyVisible
            ? [instance.measurementsCache[0]!, instance.measurementsCache.at(-1)!]
            : [instance.measurementsCache.at(-1)!],
      } as never;
    });
    try {
      const view = render(pane.transcript([undeliveredCopy, assistantBubble]));
      const row = view.container.querySelector<HTMLElement>('[data-index="1"]')!;
      expect(row).toHaveAttribute("data-bubble-key", "assistant:response-1");
      const renamed: Bubble = { ...assistantBubble, stableId: "assistant-0" };
      view.rerender(pane.transcript([undeliveredCopy, bubble, renamed]));
      expect(pane.stopScroll).toHaveBeenCalled();
      expect(pane.state.scrollTop).toBe(300);
      expect(view.container.querySelector('[data-index="2"]')).toBe(row);
    } finally {
      vi.mocked(useVirtualizer).mockImplementation(passThrough);
    }
  },
);

it("holds an undelivered-only viewport when older history loads above it", () => {
  const pane = scrolledPane({ isAtBottom: false, escapedFromLock: true });
  const view = render(pane.transcript([undeliveredCopy]));
  view.rerender(pane.transcript([undeliveredCopy], true));
  view.rerender(pane.transcript([bubble, undeliveredCopy]));
  expect(pane.stopScroll).toHaveBeenCalled();
  expect(pane.state.scrollTop).toBe(300);
});

it.each([
  { scenario: "the first snapshot", loadingPage: false },
  { scenario: "a page leaving the copy first", loadingPage: true },
])("does not hold an undelivered-only viewport for $scenario", ({ loadingPage }) => {
  const pane = scrolledPane({ isAtBottom: true, escapedFromLock: false });
  const view = render(pane.transcript([undeliveredCopy]));
  if (loadingPage) view.rerender(pane.transcript([undeliveredCopy], true));
  view.rerender(
    pane.transcript(loadingPage ? [undeliveredCopy, bubble] : [bubble, undeliveredCopy]),
  );
  expect(pane.stopScroll).not.toHaveBeenCalled();
  expect(pane.state).toEqual({ isAtBottom: true, escapedFromLock: false, scrollTop: 100 });
});

it("keeps a renamed top bubble's row across a history prepend", () => {
  // An assistant bubble is keyed by its first item, so a page that continues
  // the top turn renames it. The row must keep its node: a remount replays the
  // action row's hover fade on every page while older history loads.
  const scrollEl = document.createElement("div");
  Object.defineProperties(scrollEl, {
    scrollTop: { configurable: true, writable: true, value: 0 },
    clientHeight: { configurable: true, value: 500 },
    scrollHeight: { configurable: true, value: 1_000 },
  });
  scrollEl.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
  const transcript = (bubbles: Bubble[], conversationId = "conv-1") => (
    <Conversation>
      <ConversationContent>
        <VirtualBubbleList
          bubbles={bubbles}
          scrollEl={scrollEl}
          lastAssistantIndex={bubbles.length - 1}
          showsWorking={false}
          sessionIdle
          conversationId={conversationId}
          hasTasks={false}
          loadingMoreHistory={false}
          disableVirtualization={false}
          onGeometryChange={vi.fn()}
        />
      </ConversationContent>
    </Conversation>
  );

  const view = render(transcript([assistantBubble]));
  const row = view.container.querySelector<HTMLElement>('[data-index="0"]')!;
  expect(row).toHaveAttribute("data-bubble-key", "assistant:response-1");
  const getItemKey = vi.mocked(useVirtualizer).mock.lastCall![0].getItemKey!;

  // The page lands an earlier item of the same response: same bubble, new key.
  const renamed: Bubble = {
    ...assistantBubble,
    stableId: "assistant-0",
    items: [
      { kind: "text", itemId: "assistant-0", text: "hello first", final: true },
      ...assistantBubble.items,
    ],
  };
  view.rerender(transcript([renamed]));

  const renamedGetItemKey = vi.mocked(useVirtualizer).mock.lastCall![0].getItemKey!;
  expect(renamedGetItemKey).not.toBe(getItemKey);
  expect(renamedGetItemKey(0)).toBe("assistant:response-1");
  expect(view.container.querySelector('[data-index="0"]')).toBe(row);
  expect(row).toHaveAttribute("data-bubble-key", "assistant:response-1");

  // A genuinely earlier turn is a new row above; the renamed bubble keeps its node.
  view.rerender(transcript([bubble, renamed]));
  expect(view.container.querySelector('[data-index="1"]')).toBe(row);
  expect(view.container.querySelector('[data-index="0"]')).toHaveAttribute(
    "data-bubble-key",
    "user:user-1",
  );
  const prependedGetItemKey = vi.mocked(useVirtualizer).mock.lastCall![0].getItemKey!;
  expect(prependedGetItemKey).not.toBe(renamedGetItemKey);
  expect(prependedGetItemKey(1)).toBe("assistant:response-1");

  // A switch clears aliases even if the new conversation has the same raw keys.
  view.rerender(transcript([bubble, renamed], "conv-2"));
  const switchedGetItemKey = vi.mocked(useVirtualizer).mock.lastCall![0].getItemKey!;
  expect(switchedGetItemKey).not.toBe(prependedGetItemKey);
  expect(switchedGetItemKey(1)).toBe("assistant:assistant-0");
});

function fakeTranscriptScroller() {
  const scrollEl = document.createElement("div");
  Object.defineProperties(scrollEl, {
    clientHeight: { configurable: true, value: 500 },
    scrollHeight: { configurable: true, value: 5_000 },
  });
  scrollEl.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
  const holder: { scroller: HTMLElement | null } = { scroller: null };
  Object.defineProperty(scrollEl, "scrollTop", {
    configurable: true,
    get: () => holder.scroller?.scrollTop ?? 1_000,
    set: (value) => {
      if (holder.scroller) holder.scroller.scrollTop = value;
    },
  });
  return { scrollEl, holder };
}

function mountTranscript(
  view: { container: HTMLElement },
  holder: { scroller: HTMLElement | null },
) {
  const wrapper = view.container.querySelector<HTMLElement>("[data-index]")!.parentElement!;
  holder.scroller = wrapper.closest('[role="log"]')!.firstElementChild as HTMLElement;
  return { wrapper, scroller: holder.scroller };
}

function recordResizeObservers(scrollEl: HTMLElement) {
  const observers: { callback: () => void; targets: Element[] }[] = [];
  class RecordingResizeObserver {
    targets: Element[] = [];
    callback: () => void;
    constructor(callback: () => void) {
      this.callback = callback;
      observers.push(this);
    }
    observe(target: Element) {
      this.targets.push(target);
    }
    disconnect() {
      this.targets = [];
    }
    unobserve() {}
  }
  vi.stubGlobal("ResizeObserver", RecordingResizeObserver);
  return () => {
    act(() => {
      for (const observer of observers) {
        if (observer.targets.includes(scrollEl)) observer.callback();
      }
    });
  };
}

function recordAnimationFrames() {
  const frames = new Map<number, FrameRequestCallback>();
  let latest = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++latest, callback);
    return latest;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  return {
    latest: () => latest,
    run: (id: number) => {
      const callback = frames.get(id);
      expect(callback).toBeDefined();
      frames.delete(id);
      act(() => callback!(performance.now()));
    },
  };
}

function mockRowGrowth(height: number) {
  const passThrough = vi.mocked(useVirtualizer).getMockImplementation()!;
  vi.mocked(useVirtualizer).mockImplementation((options) => {
    const items = Array.from({ length: options.count }, (_, index) => {
      const start = (options.scrollMargin ?? 0) + index * height;
      return {
        index,
        key: options.getItemKey!(index),
        start,
        size: height,
        end: start + height,
        lane: 0,
      };
    });
    return {
      ...passThrough(options),
      getVirtualItems: () => items,
      getTotalSize: () => options.count * height,
      getVirtualItemForOffset: (offset: number) =>
        items.findLast((item) => item.start <= offset) ?? items[0],
      getOffsetForIndex: (index: number) => [items[index]?.start, "start"],
      measurementsCache: items,
    } as never;
  });
  return () => vi.mocked(useVirtualizer).mockImplementation(passThrough);
}

const renamedAssistant: Bubble = {
  ...assistantBubble,
  stableId: "assistant-0",
  items: [
    { kind: "text", itemId: "assistant-0", text: "earlier work", final: true },
    ...assistantBubble.items,
  ],
};

it("compensates a prepend during a restore without a saved position", () => {
  const { scrollEl, holder } = fakeTranscriptScroller();
  const deliver = recordResizeObservers(scrollEl);
  const restoreMock = mockRowGrowth(200);
  const before: Bubble[] = [
    assistantBubble,
    ...[1, 2, 3, 4].map((index) => ({ ...bubble, itemId: `user-${index}` })),
  ];
  let contentTop = 1_000;
  const previousConversation = useChatStore.getState().conversationId;
  try {
    useChatStore.setState({ conversationId: "switch-from" });
    const view = render(list(false, scrollEl, vi.fn(), false, before, "switch-from"));
    const { wrapper, scroller } = mountTranscript(view, holder);
    wrapper.getBoundingClientRect = () => ({ top: contentTop - scrollEl.scrollTop }) as DOMRect;
    act(() => useChatStore.setState({ conversationId: "restore-bottom" }));
    view.rerender(list(false, scrollEl, vi.fn(), false, before, "restore-bottom"));
    expect(scroller.scrollTop).toBe(4_499);
    scrollEl.scrollTop = 2_000;
    deliver();

    contentTop = 946;
    const after: Bubble[] = [
      { ...bubble, itemId: "older-0" },
      { ...bubble, itemId: "older-1" },
      ...before,
    ];
    view.rerender(list(false, scrollEl, vi.fn(), false, after, "restore-bottom"));
    expect(scroller.scrollTop).toBe(2_000 + 400 - 54);
    deliver();
    expect(scroller.scrollTop).toBe(2_000 + 400 - 54);
  } finally {
    cleanup();
    useChatStore.setState({ conversationId: previousConversation });
    restoreMock();
    vi.unstubAllGlobals();
  }
});

it.each([
  { name: "small older row", rowGrowth: 33, rowHeight: 33, renameOnly: false },
  { name: "equal older row", rowGrowth: 54, rowHeight: 54, renameOnly: false },
  { name: "two older rows", rowGrowth: 400, rowHeight: 200, renameOnly: false },
  { name: "rename without growth", rowGrowth: 0, rowHeight: 200, renameOnly: true },
])(
  "keeps a saved anchor through a restore frame before observer delivery: $name",
  ({ rowGrowth, rowHeight, renameOnly }) => {
    const { scrollEl, holder } = fakeTranscriptScroller();
    const deliver = recordResizeObservers(scrollEl);
    const restoreMock = mockRowGrowth(rowHeight);
    const frames = recordAnimationFrames();
    const before: Bubble[] = [
      assistantBubble,
      ...[1, 2, 3, 4].map((index) => ({ ...bubble, itemId: `user-${index}` })),
    ];
    const conversationId = `saved-anchor-${rowGrowth}`;
    const previousConversation = useChatStore.getState().conversationId;
    const savedScrollTop = 1_000 + rowHeight + 10;
    let contentTop = 1_000;
    try {
      useChatStore.setState({ conversationId });
      const view = render(list(false, scrollEl, vi.fn(), false, before, conversationId));
      const { wrapper } = mountTranscript(view, holder);
      wrapper.getBoundingClientRect = () => ({ top: contentTop - scrollEl.scrollTop }) as DOMRect;
      frames.run(frames.latest());
      frames.run(frames.latest());
      scrollEl.scrollTop = savedScrollTop;
      fireEvent.scroll(scrollEl);

      act(() => useChatStore.setState({ conversationId: "other-conversation" }));
      view.rerender(list(false, scrollEl, vi.fn(), false, before, "other-conversation"));
      act(() => useChatStore.setState({ conversationId }));
      view.rerender(list(false, scrollEl, vi.fn(), false, before, conversationId));
      deliver();
      expect(scrollEl.scrollTop).toBe(savedScrollTop);
      const restoreFrame = frames.latest();

      contentTop = 946;
      const after: Bubble[] = renameOnly
        ? [renamedAssistant, ...before.slice(1)]
        : [
            ...Array.from({ length: rowGrowth / rowHeight }, (_, index) => ({
              ...bubble,
              itemId: `older-${index}`,
            })),
            ...before,
          ];
      view.rerender(list(false, scrollEl, vi.fn(), false, after, conversationId));
      const expectedScrollTop = savedScrollTop + rowGrowth - 54;
      const anchorPosition = () => contentTop + rowHeight + rowGrowth - scrollEl.scrollTop;
      expect(vi.mocked(useVirtualizer).mock.lastCall?.[0].scrollMargin).toBe(946);
      expect(scrollEl.scrollTop).toBe(expectedScrollTop);
      expect(anchorPosition()).toBe(-10);
      const pinWrite = vi.spyOn(scrollEl, "scrollTop", "set");
      frames.run(restoreFrame);
      expect(pinWrite).toHaveBeenCalledWith(expectedScrollTop);
      pinWrite.mockRestore();
      expect(anchorPosition()).toBe(-10);
      deliver();
      expect(scrollEl.scrollTop).toBe(expectedScrollTop);
      expect(anchorPosition()).toBe(-10);
    } finally {
      cleanup();
      useChatStore.setState({ conversationId: previousConversation });
      restoreMock();
      vi.unstubAllGlobals();
    }
  },
);

it("leaves the above-list shift to the observer during normal paging", () => {
  const { scrollEl, holder } = fakeTranscriptScroller();
  const deliver = recordResizeObservers(scrollEl);
  const frames = recordAnimationFrames();
  const restoreMock = mockRowGrowth(200);
  const before: Bubble[] = [1, 2, 3, 4].map((index) => ({ ...bubble, itemId: `user-${index}` }));
  let contentTop = 1_000;
  const previousConversation = useChatStore.getState().conversationId;
  try {
    useChatStore.setState({ conversationId: "paging" });
    const view = render(list(false, scrollEl, vi.fn(), false, before, "paging"));
    const { wrapper, scroller } = mountTranscript(view, holder);
    wrapper.getBoundingClientRect = () => ({ top: contentTop - scrollEl.scrollTop }) as DOMRect;
    frames.run(frames.latest());
    frames.run(frames.latest());
    scrollEl.scrollTop = 1_000;
    contentTop = 946;
    view.rerender(
      list(false, scrollEl, vi.fn(), false, [{ ...bubble, itemId: "older" }, ...before], "paging"),
    );
    expect(scroller.scrollTop).toBe(1_200);
    deliver();
    expect(scroller.scrollTop).toBe(1_146);
  } finally {
    cleanup();
    useChatStore.setState({ conversationId: previousConversation });
    restoreMock();
    vi.unstubAllGlobals();
  }
});

/**
 * Renders the list over a mocked virtualizer whose model is `model.rows`
 * (list-relative, mutable) and whose rendered window is `model.window` (all rows
 * when unset), with StickToBottom's own scroller standing in for the browser.
 * `notify` plays a change back through the virtualizer's onChange, the way a
 * ResizeObserver batch or a mount measurement reaches it.
 */
function renderHeldList(model: {
  rows: { key: string; start: number; size: number }[];
  window?: number[];
  scrollHeight?: () => number;
}) {
  const passThrough = vi.mocked(useVirtualizer).getMockImplementation()!;
  vi.mocked(useVirtualizer).mockImplementation((options) => {
    const items = () =>
      model.rows.map((row, index) => ({
        index,
        key: row.key,
        start: options.scrollMargin! + row.start,
        size: row.size,
        end: options.scrollMargin! + row.start + row.size,
        lane: 0,
      }));
    const instance = { ...passThrough(options) } as Record<string, unknown>;
    Object.defineProperty(instance, "measurementsCache", { get: items });
    return Object.assign(instance, {
      getVirtualItems: () => {
        const all = items();
        return model.window ? model.window.map((index) => all[index]!) : all;
      },
      getVirtualItemForOffset: (offset: number) =>
        items().findLast((item) => item.start <= offset) ?? items()[0],
      getTotalSize: () => model.rows.at(-1)!.start + model.rows.at(-1)!.size,
    }) as never;
  });
  const bubbles = model.rows.map((row) => ({ ...bubble, itemId: row.key.slice("user:".length) }));
  const view = render(list(false, document.createElement("div"), vi.fn(), false, bubbles));
  // The hold writes through StickToBottom, so hand it StickToBottom's own scroller.
  const scroller = view.container.querySelector<HTMLElement>('[role="log"] > div')!;
  let top = 0;
  const scrollHeight = model.scrollHeight ?? (() => 100_000);
  Object.defineProperties(scroller, {
    scrollTop: {
      configurable: true,
      get: () => top,
      // The browser clamps to the bottom the list has grown to so far.
      set: (value: number) => {
        top = Math.max(0, Math.min(value, scrollHeight() - 500));
      },
    },
    clientHeight: { configurable: true, value: 500 },
    scrollHeight: { configurable: true, get: scrollHeight },
  });
  scroller.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
  // The list sits at the scroller's top: its offset is 0 wherever it is scrolled.
  const wrapper = view.container.querySelector<HTMLElement>("[data-index]")!.parentElement!;
  wrapper.getBoundingClientRect = () => ({ top: -top }) as DOMRect;
  const rerender = () => view.rerender(list(false, scroller, vi.fn(), false, bubbles));
  return {
    scroller,
    rerender,
    notify: () => vi.mocked(useVirtualizer).mock.lastCall![0].onChange!(undefined as never, false),
    restore: () => vi.mocked(useVirtualizer).mockImplementation(passThrough),
    virtualizer: () =>
      vi.mocked(useVirtualizer).mock.results.at(-1)!.value as {
        shouldAdjustScrollPositionOnItemSizeChange?: () => boolean;
      },
  };
}

/** Rows 200px tall, 16px apart, the `grown` one `extra` taller. */
function heldRows(
  count: number,
  grown = -1,
  extra = 0,
  moreGrowth: readonly (readonly [index: number, extra: number])[] = [],
) {
  let start = 0;
  return Array.from({ length: count }, (_, index) => {
    const size =
      200 +
      (index === grown ? extra : 0) +
      moreGrowth.reduce((sum, [at, more]) => sum + (at === index ? more : 0), 0);
    const row = { key: `user:user-${index}`, start, size };
    start += size + 16;
    return row;
  });
}

it("holds the row under the reader while rows above it change height", () => {
  const model = { rows: heldRows(3) };
  const held = renderHeldList(model);
  try {
    held.scroller.scrollTop = 216;
    held.rerender();
    expect(held.scroller.scrollTop).toBe(216);
    // The hold is the only in-list compensation; the library's own is off.
    expect(held.virtualizer().shouldAdjustScrollPositionOnItemSizeChange?.()).toBe(false);

    // The row above the reader grows by 100: the reader's row keeps its place.
    model.rows = heldRows(3, 0, 100);
    held.notify();
    expect(held.scroller.scrollTop).toBe(316);

    // It shrinks back: so does the offset.
    model.rows = heldRows(3);
    held.notify();
    expect(held.scroller.scrollTop).toBe(216);

    // The reader's own row grows below its top: nothing above it moved.
    model.rows = heldRows(3, 1, 300);
    held.notify();
    expect(held.scroller.scrollTop).toBe(216);
  } finally {
    held.restore();
  }
});

it("holds the reader's row when it has left the rendered window", () => {
  // The window the virtualizer renders after a change need not include the
  // reader's row any more (a row above it grew by a few thousand pixels); the
  // hold finds it in the measurements of every row.
  const model: { rows: ReturnType<typeof heldRows>; window?: number[] } = { rows: heldRows(12) };
  const held = renderHeldList(model);
  try {
    held.scroller.scrollTop = 6 * 216;
    held.rerender();
    held.notify();
    model.rows = heldRows(12, 2, 3_000);
    model.window = [0, 1, 2, 3];
    held.notify();
    expect(held.scroller.scrollTop).toBe(6 * 216 + 3_000);
  } finally {
    held.restore();
  }
});

it("lands a hold write the browser clamped once the list has grown", () => {
  let sizer = 2_000;
  const model = { rows: heldRows(8), scrollHeight: () => sizer };
  const held = renderHeldList(model);
  try {
    held.scroller.scrollTop = 1_400;
    held.rerender();
    held.notify();
    // A row above grows by 600 while the list's sizer still reads 2,000: the
    // write is clamped at the old bottom.
    model.rows = heldRows(8, 1, 600);
    held.notify();
    expect(held.scroller.scrollTop).toBe(1_500);
    // The sizer catches up in the next commit: the rest of the hold lands.
    sizer = 2_600;
    held.rerender();
    expect(held.scroller.scrollTop).toBe(2_000);

    // Clamped again, and the reader scrolls before the list grows: their
    // position wins and nothing lands later.
    model.rows = heldRows(8, 1, 1_000);
    held.notify();
    expect(held.scroller.scrollTop).toBe(2_100);
    held.scroller.scrollTop = 1_800;
    fireEvent.scroll(held.scroller);
    sizer = 3_000;
    held.rerender();
    expect(held.scroller.scrollTop).toBe(1_800);
  } finally {
    held.restore();
  }
});

it("adds a second hold to one the browser clamped before the list grew", () => {
  let sizer = 2_000;
  const model = { rows: heldRows(8), scrollHeight: () => sizer };
  const held = renderHeldList(model);
  try {
    held.scroller.scrollTop = 1_400;
    held.rerender();
    held.notify();
    // +600 lands 500 short; another row grows by 50 before the sizer catches up.
    model.rows = heldRows(8, 1, 600);
    held.notify();
    expect(held.scroller.scrollTop).toBe(1_500);
    // Row 5 sits above where the reader meant to be, though below where the clamp left them.
    model.rows = heldRows(8, 1, 600, [[5, 50]]);
    held.notify();
    sizer = 3_000;
    held.rerender();
    expect(held.scroller.scrollTop).toBe(2_050);
  } finally {
    held.restore();
  }
});
