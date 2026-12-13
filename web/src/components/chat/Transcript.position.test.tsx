// The reader's place in the transcript on real TanStack Virtual core, over the
// scroll harness: history pages, the header above the rows, renames, restores
// and re-measures keep the row the reader is reading within a pixel.

import { cleanup } from "@testing-library/react";
import type * as ReactVirtualModule from "@tanstack/react-virtual";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bubbleKey } from "./chatBubbleParts";
import type { Bubble } from "@/lib/renderItems";
import type * as ChatBubblePartsModule from "./chatBubbleParts";
import {
  type MountedTranscript,
  type TranscriptView,
  mountTranscript,
  resetTranscriptHarness,
} from "./testing/transcriptHarness";

vi.mock("@tanstack/react-virtual", async (importOriginal) => {
  const original = await importOriginal<typeof ReactVirtualModule>();
  return original;
});
vi.mock("./chatBubbleParts", async (importOriginal) => {
  const original = await importOriginal<typeof ChatBubblePartsModule>();
  // An assistant row lays out from its items, each a block the harness sizes.
  return {
    ...original,
    BubbleView: ({ bubble }: { bubble: Bubble }) =>
      bubble.kind === "assistant" ? (
        <div>
          {bubble.items.map((item) => (
            <div key={item.itemId} data-testid={`item:${item.itemId}`} />
          ))}
        </div>
      ) : (
        <div />
      ),
  };
});

vi.setConfig({ testTimeout: 30_000 });

const VIEWPORT = 500;
let mounted: MountedTranscript | null = null;
let conversation = 0;

afterEach(() => {
  cleanup();
  resetTranscriptHarness(mounted);
  mounted = null;
});

const user = (itemId: string, undelivered = false): Bubble => ({
  kind: "user",
  itemId,
  content: [{ type: "input_text", text: itemId }],
  ...(undelivered ? { undelivered: true } : {}),
});
type AssistantBubble = Extract<Bubble, { kind: "assistant" }>;
const assistant = (stableId: string, responseId = "response-1"): AssistantBubble => ({
  kind: "assistant",
  responseId,
  stableId,
  lifecycle: "completed",
  error: null,
  items: [{ kind: "text", itemId: stableId, text: stableId, final: true }],
});

/** A view's header: a block the harness sizes by its test id. */
const header = <div data-testid="header" />;

async function mount(
  view: Omit<TranscriptView, "conversationId"> & { conversationId?: string },
  heights: Record<string, number>,
) {
  conversation += 1;
  const sizes = new Map(Object.entries(heights));
  mounted = await mountTranscript(
    { conversationId: `position-${conversation}`, header, ...view },
    { viewport: VIEWPORT, heightOf: (key) => sizes.get(key) },
  );
  await mounted.settle();
  return { ...mounted, sizes };
}

/** The reader scrolls the pane to `top` with the wheel. */
async function readerAt(m: MountedTranscript, top: number) {
  m.h.wheel(top - m.h.pane().scrollTop);
  await m.settle();
}

/** Scroll through every row once, so offsets are real heights rather than estimates. */
async function measureEveryRow(m: MountedTranscript) {
  while (m.h.pane().scrollTop > 0) {
    m.h.wheel(-VIEWPORT);
    // oxlint-disable-next-line no-await-in-loop -- one step after another
    await m.settle();
  }
}

const many = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, index) => user(`${prefix}-${index}`));
const heightsOf = (bubbles: Bubble[], height: number) =>
  Object.fromEntries(bubbles.map((bubble) => [bubbleKey(bubble), height]));

it.each([false, true])(
  "holds the visible row when a leading undelivered copy stays first (copy visible: %s)",
  async (copyVisible) => {
    const copy = user("copy", true);
    const rows = many("row", 8);
    const m = await mount(
      { bubbles: [copy, ...rows, assistant("response-1")] },
      { header: 40, "user:copy": 300, ...heightsOf(rows, 200), "assistant:response-1": 200 },
    );
    await readerAt(m, copyVisible ? 100 : 900);
    expect(m.follow().following).toBe(false);
    // The row at the top of the view: the copy itself while it is in view.
    const key = copyVisible ? "user:copy" : "user:row-3";
    const before = m.h.viewportTop(key);
    // A page lands an older row under the copy, which stays first.
    m.sizes.set("user:older", 180);
    m.show({ ...m.view(), bubbles: [copy, user("older"), ...rows, assistant("response-1")] });
    await m.settle();
    expect(m.follow().following).toBe(false);
    expect(Math.abs(m.h.viewportTop(key) - before)).toBeLessThanOrEqual(1);
  },
);

it.each([
  ["100px into the copy", 40 + 100],
  ["at the top of the pane", 0],
  ["inside the header", 20],
])(
  "leaves a reader of a leading undelivered copy alone when a page renames the reply below it: %s",
  async (_name, top) => {
    const copy = user("copy", true);
    const reply = assistant("response-1");
    const m = await mount(
      { bubbles: [copy, reply, ...many("row", 3)] },
      {
        header: 40,
        "user:copy": 900,
        "assistant:response-1": 200,
        ...heightsOf(many("row", 3), 200),
      },
    );
    await readerAt(m, top);
    const before = m.h.viewportTop("user:copy");
    // A page extends the reply at its top; its row keeps its key and grows by 300px.
    m.sizes.set("assistant:response-1", 500);
    const renamed: AssistantBubble = {
      ...assistant("earlier"),
      items: [
        { kind: "text", itemId: "earlier", text: "earlier work", final: true },
        { kind: "text", itemId: "response-1", text: "response-1", final: true },
      ],
    };
    m.show({ ...m.view(), bubbles: [copy, renamed, ...many("row", 3)] });
    await m.settle();
    expect(m.follow().following).toBe(false);
    expect(Math.abs(m.h.viewportTop("user:copy") - before)).toBeLessThanOrEqual(1);
  },
);

it("leaves a reader between two leading undelivered copies alone when a page renames the reply after them", async () => {
  const first = user("copy-a", true);
  const second = user("copy-b", true);
  const reply = assistant("response-1");
  const m = await mount(
    { bubbles: [first, second, reply, ...many("row", 3)] },
    {
      header: 40,
      "user:copy-a": 300,
      "user:copy-b": 300,
      "assistant:response-1": 200,
      ...heightsOf(many("row", 3), 200),
    },
  );
  // The reader's view starts in the gap after the first copy.
  await readerAt(m, m.h.viewportTop("user:copy-b") + m.h.pane().scrollTop - 8);
  const before = m.h.viewportTop("user:copy-b");
  m.sizes.set("assistant:response-1", 500);
  const renamed: AssistantBubble = {
    ...assistant("earlier"),
    items: [
      { kind: "text", itemId: "earlier", text: "earlier work", final: true },
      { kind: "text", itemId: "response-1", text: "response-1", final: true },
    ],
  };
  m.show({ ...m.view(), bubbles: [first, second, renamed, ...many("row", 3)] });
  await m.settle();
  expect(Math.abs(m.h.viewportTop("user:copy-b") - before)).toBeLessThanOrEqual(1);
});

it("holds an undelivered-only viewport when older history loads above it", async () => {
  const copy = user("copy", true);
  const m = await mount({ bubbles: [copy] }, { header: 40, "user:copy": 2_000, "user:older": 300 });
  await readerAt(m, 300);
  const before = m.h.viewportTop("user:copy");
  m.show({ ...m.view(), bubbles: [copy], loadingMoreHistory: true });
  m.show({ ...m.view(), bubbles: [user("older"), copy] });
  await m.settle();
  expect(m.follow().following).toBe(false);
  expect(Math.abs(m.h.viewportTop("user:copy") - before)).toBeLessThanOrEqual(1);
});

it.each([
  { scenario: "the first snapshot", loadingPage: false },
  { scenario: "a page leaving the copy first", loadingPage: true },
])("keeps following an undelivered-only transcript on $scenario", async ({ loadingPage }) => {
  const copy = user("copy", true);
  const m = await mount({ bubbles: [copy] }, { header: 40, "user:copy": 2_000, "user:older": 300 });
  expect(m.follow().following).toBe(true);
  if (loadingPage) m.show({ ...m.view(), bubbles: [copy], loadingMoreHistory: true });
  m.show({
    ...m.view(),
    bubbles: loadingPage ? [copy, user("older")] : [user("older"), copy],
  });
  await m.settle();
  expect(m.follow().following).toBe(true);
  expect(m.h.distance()).toBeLessThanOrEqual(1);
});

it("keeps the reader's row when a page lands and the header shrinks together", async () => {
  // Normal paging: the history indicator above the rows goes as the page lands.
  const rows = many("row", 12);
  const m = await mount({ bubbles: rows }, { header: 94, ...heightsOf(rows, 200) });
  await readerAt(m, 1_000);
  const before = m.h.viewportTop("user:row-5");
  m.sizes.set("header", 40);
  m.sizes.set("user:older", 200);
  m.show({ ...m.view(), bubbles: [user("older"), ...rows] });
  await m.settle();
  expect(m.follow().following).toBe(false);
  expect(Math.abs(m.h.viewportTop("user:row-5") - before)).toBeLessThanOrEqual(1);
});

it("keeps the reader's row when content above the list changes height", async () => {
  // The task tracker's inset above the list grows (pt-4 to pt-20), with no change in the list.
  const rows = many("row", 12);
  const m = await mount(
    { bubbles: rows, above: <div data-testid="inset" /> },
    { header: 40, inset: 16, ...heightsOf(rows, 200) },
  );
  await readerAt(m, 1_000);
  const before = m.h.viewportTop("user:row-5");
  m.sizes.set("inset", 80);
  await m.settle();
  expect(Math.abs(m.h.viewportTop("user:row-5") - before)).toBeLessThanOrEqual(1);
});

it("compensates a prepend during a restore without a saved position", async () => {
  const rows = [assistant("response-1"), ...many("row", 4)];
  const heights = { header: 94, ...heightsOf(rows, 200), "user:older-0": 200, "user:older-1": 200 };
  const m = await mount(
    { bubbles: many("away", 3) },
    { ...heights, ...heightsOf(many("away", 3), 200) },
  );
  // A conversation with no saved view opens at its end.
  const restored = `position-${conversation}-restored`;
  m.show({ ...m.view(), conversationId: restored, bubbles: rows });
  await m.frames(2);
  expect(m.h.distance()).toBeLessThanOrEqual(1);
  // The reader scrolls up during the restore's frames.
  m.h.wheel(-300);
  await m.frames(2);
  const before = m.h.viewportTop("user:row-1");
  m.sizes.set("header", 40);
  m.show({ ...m.view(), bubbles: [user("older-0"), user("older-1"), ...rows] });
  await m.settle();
  expect(m.follow().following).toBe(false);
  expect(Math.abs(m.h.viewportTop("user:row-1") - before)).toBeLessThanOrEqual(1);
});

it.each([
  { name: "small older row", rowGrowth: 33, rowHeight: 33, renameOnly: false },
  { name: "equal older row", rowGrowth: 54, rowHeight: 54, renameOnly: false },
  { name: "two older rows", rowGrowth: 400, rowHeight: 200, renameOnly: false },
  { name: "rename without growth", rowGrowth: 0, rowHeight: 200, renameOnly: true },
])(
  "keeps a saved anchor through a restore and the page after it: $name",
  async ({ rowGrowth, rowHeight, renameOnly }) => {
    const rows = [assistant("response-1"), ...many("row", 6)];
    const away = many("away", 3);
    const heights: Record<string, number> = {
      header: 94,
      ...heightsOf(rows, 200),
      ...heightsOf(away, 200),
      "assistant:earlier": 200,
    };
    for (let index = 0; index < 2; index++) heights[`user:older-${index}`] = rowHeight;
    const m = await mount({ bubbles: rows }, heights);
    const home = m.view();
    await measureEveryRow(m);
    // The reader leaves the conversation 10px into the second row.
    await readerAt(m, 94 + 16 + 200 + 16 + 10);
    const before = m.h.viewportTop("user:row-0");
    m.show({ ...home, conversationId: `${home.conversationId}-away`, bubbles: away });
    await m.settle();
    m.show(home);
    await m.frames(1);
    expect(Math.abs(m.h.viewportTop("user:row-0") - before)).toBeLessThanOrEqual(1);
    // Within the restore's frames a page lands and the header shrinks.
    m.sizes.set("header", 40);
    const renamed: AssistantBubble = {
      ...assistant("earlier"),
      items: [
        { kind: "text", itemId: "earlier", text: "earlier work", final: true },
        { kind: "text", itemId: "response-1", text: "response-1", final: true },
      ],
    };
    m.show({
      ...home,
      bubbles: renameOnly
        ? [renamed, ...rows.slice(1)]
        : [
            ...Array.from({ length: rowGrowth / rowHeight }, (_, index) => user(`older-${index}`)),
            ...rows,
          ],
    });
    await m.settle();
    expect(Math.abs(m.h.viewportTop("user:row-0") - before)).toBeLessThanOrEqual(1);
  },
);

it("corrects a re-measure above the reader with one exact write", async () => {
  const rows = many("row", 20);
  const m = await mount({ bubbles: rows }, { header: 40, ...heightsOf(rows, 140) });
  await measureEveryRow(m);
  await readerAt(m, 1_200);
  const key = "user:row-10";
  const before = m.h.viewportTop(key);
  m.h.clearWrites();
  // A row above the reader is re-measured 40px shorter.
  m.sizes.set("user:row-6", 100);
  await m.settle();
  expect(m.h.writes()).toHaveLength(1);
  expect(Math.abs(m.h.viewportTop(key) - before)).toBeLessThanOrEqual(1);
});

it("leaves the reader's view alone when a row below it changes height", async () => {
  const rows = many("row", 20);
  const m = await mount({ bubbles: rows }, { header: 40, ...heightsOf(rows, 140) });
  await measureEveryRow(m);
  await readerAt(m, 1_200);
  const before = m.h.viewportTop("user:row-8");
  m.h.clearWrites();
  m.sizes.set("user:row-12", 400);
  await m.settle();
  expect(m.h.writes()).toEqual([]);
  expect(m.h.viewportTop("user:row-8")).toBe(before);
});

it("keeps the reader's row through a 300-row page of mixed heights", async () => {
  const rows = many("row", 50);
  const older = many("older", 300);
  const heights: Record<string, number> = { header: 40, ...heightsOf(rows, 200) };
  older.forEach((bubble, index) => {
    heights[bubbleKey(bubble)] = [40, 900, 120, 0, 600][index % 5]!;
  });
  const m = await mount({ bubbles: rows }, heights);
  await measureEveryRow(m);
  await readerAt(m, 4_000);
  const before = m.h.viewportTop("user:row-19");
  m.show({ ...m.view(), bubbles: [...older, ...rows] });
  await m.settle();
  expect(m.follow().following).toBe(false);
  expect(Math.abs(m.h.viewportTop("user:row-19") - before)).toBeLessThanOrEqual(1);
});

it.each([
  ["a row below the renamed one", "user:row-0", 40 + 600 + 16 + 20],
  ["the renamed row itself, by its bottom edge", "assistant:response-1", 40 + 300],
  ["the renamed row from the top of the pane", "assistant:response-1", 0],
  ["the renamed row from inside the header", "assistant:response-1", 20],
  ["the renamed row from exactly its top", "assistant:response-1", 40],
])(
  "keeps the reader's place when a page renames the top row and adds rows: %s",
  async (_name, key, top) => {
    const rows = [assistant("response-1"), ...many("row", 8)];
    const m = await mount(
      { bubbles: rows },
      { header: 40, ...heightsOf(rows, 200), "assistant:response-1": 600, "user:older": 200 },
    );
    // Reading the renamed row's lower part, or the row below it.
    await readerAt(m, top);
    const edge = () =>
      key === "user:row-0" ? m.h.viewportTop(key) : m.h.viewportTop(key) + m.sizes.get(key)!;
    const before = edge();
    // The page continues the top turn: the row grows at its top and an older row lands above.
    const renamed: AssistantBubble = {
      ...assistant("earlier"),
      items: [
        { kind: "text", itemId: "earlier", text: "earlier work", final: true },
        { kind: "text", itemId: "response-1", text: "response-1", final: true },
      ],
    };
    m.sizes.set("assistant:response-1", 900);
    m.show({ ...m.view(), bubbles: [user("older"), renamed, ...rows.slice(1)] });
    await m.settle();
    expect(Math.abs(edge() - before)).toBeLessThanOrEqual(1);
  },
);

it("corrects a re-measure above the reader while they scroll up", async () => {
  const rows = many("row", 20);
  const m = await mount({ bubbles: rows }, { header: 40, ...heightsOf(rows, 280) });
  await readerAt(m, 1_600);
  m.h.wheel(-100);
  await m.frames();
  const before = m.h.viewportTop("user:row-5");
  // A row entirely above the fold settles 60px taller during the upward scroll.
  m.sizes.set("user:row-3", 340);
  await m.frames(2);
  expect(Math.abs(m.h.viewportTop("user:row-5") - before)).toBeLessThanOrEqual(1);
});

it("corrects a row that changed while unmounted when it mounts again above the reader", async () => {
  const rows = many("row", 40);
  const m = await mount({ bubbles: rows }, { header: 40, ...heightsOf(rows, 140) });
  await readerAt(m, 300);
  // The reader goes far down; row 1 unmounts, and its content changes meanwhile.
  await readerAt(m, 4_000);
  m.sizes.set("user:row-1", 400);
  // Back up, with row 1 remounting above the reader's row.
  await readerAt(m, 600);
  const key = "user:row-6";
  const before = m.h.viewportTop(key);
  await m.settle();
  expect(Math.abs(m.h.viewportTop(key) - before)).toBeLessThanOrEqual(1);
});

it("corrects a row crossing the top that changed while unmounted, when it mounts again", async () => {
  const rows = many("row", 40);
  // The row after it is taller than the view, so only the remount rule holds it.
  const m = await mount(
    { bubbles: rows },
    { header: 40, ...heightsOf(rows, 140), "user:row-2": 900 },
  );
  // The reader is 70px into row 1.
  await readerAt(m, 0);
  const top = m.h.viewportTop("user:row-1") + m.h.pane().scrollTop + 70;
  await readerAt(m, top);
  const before = m.h.viewportTop("user:row-2");
  await readerAt(m, 4_000);
  m.sizes.set("user:row-1", 400);
  m.h.wheel(top - m.h.pane().scrollTop);
  await m.settle();
  expect(Math.abs(m.h.viewportTop("user:row-2") - before)).toBeLessThanOrEqual(1);
});

it.each([
  ["a mixed batch (above shrinks, below grows)", { "user:row-2": 230, "user:row-7": 400 }],
  ["a zero-net change above", { "user:row-2": 330, "user:row-3": 230 }],
])("keeps the reader's row through %s in one frame", async (_name, changes) => {
  const rows = many("row", 20);
  const m = await mount({ bubbles: rows }, { header: 40, ...heightsOf(rows, 280) });
  await readerAt(m, 1_200);
  const before = m.h.viewportTop("user:row-5");
  for (const [key, height] of Object.entries(changes)) m.sizes.set(key, height);
  await m.settle();
  expect(Math.abs(m.h.viewportTop("user:row-5") - before)).toBeLessThanOrEqual(1);
});

describe("inside a row taller than the view", () => {
  const tall: AssistantBubble = {
    ...assistant("tall"),
    items: ["a", "b", "c"].map((itemId) => ({ kind: "text", itemId, text: itemId, final: true })),
  };
  /** A reader 200px into item b of a tall reply (items 800px each) between short rows. */
  async function readingInside() {
    const before = many("row", 6);
    const after = many("after", 2);
    const m = await mount(
      { bubbles: [...before, tall, ...after] },
      {
        header: 40,
        ...heightsOf(before, 280),
        ...heightsOf(after, 280),
        "item:a": 800,
        "item:b": 800,
        "item:c": 800,
      },
    );
    await readerAt(m, 40 + 6 * 296 + 800 + 200);
    const top = () => m.h.viewportTop("item:b");
    return { m, top, start: top() };
  }

  it("holds the reading point when something above it in the row grows", async () => {
    const { m, top, start } = await readingInside();
    m.sizes.set("item:a", 1_100);
    await m.settle();
    expect(Math.abs(top() - start)).toBeLessThanOrEqual(1);
  });

  it("leaves the view alone when the row grows below the reading point (streaming)", async () => {
    const { m, top, start } = await readingInside();
    m.h.clearWrites();
    m.sizes.set("item:c", 1_100);
    await m.settle();
    expect(m.h.writes()).toEqual([]);
    expect(top()).toBe(start);
  });

  it("holds a change above the reading point that a scroll event reports before its measure", async () => {
    const { m, top, start } = await readingInside();
    m.sizes.set("item:a", 1_100);
    // The reader's wheel lands in the same frame, ahead of the row's measure.
    m.h.wheel(10);
    await m.settle();
    expect(Math.abs(top() - (start - 10))).toBeLessThanOrEqual(1);
  });

  it("limit: changes above and below in one frame are held by the larger part", async () => {
    const { m, top, start } = await readingInside();
    m.sizes.set("item:a", 1_100);
    m.sizes.set("item:c", 900);
    await m.settle();
    // The row grew 400px, all of it held; the 100px below is the error.
    expect(Math.abs(top() - start)).toBeLessThanOrEqual(100);
  });

  it("limit: a zero-net change inside the row moves the reader by the change above", async () => {
    const { m, top, start } = await readingInside();
    m.sizes.set("item:a", 1_000);
    m.sizes.set("item:c", 600);
    await m.settle();
    // The row's height is unchanged, so nothing is measured and nothing is held.
    expect(top()).toBe(start + 200);
  });
});
