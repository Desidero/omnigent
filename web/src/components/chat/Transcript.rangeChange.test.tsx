// A commit that changes the mounted range: React removes the rows leaving the
// window before it updates the row block's style, and on iOS a layout of that
// in-between DOM clamped the pane to its range. Over the scroll harness, laying
// out at each removal (`layoutOnRemoval`, a worst case) and firing `scrollend`,
// with the real virtual-core.

import { cleanup } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Bubble } from "@/lib/renderItems";
import type * as ChatBubblePartsModule from "./chatBubbleParts";
import {
  type MountedTranscript,
  mountTranscript,
  resetTranscriptHarness,
} from "./testing/transcriptHarness";

vi.mock("@tanstack/react-virtual", async (importOriginal) => importOriginal());
vi.mock("./chatBubbleParts", async (importOriginal) => {
  const original = await importOriginal<typeof ChatBubblePartsModule>();
  return {
    ...original,
    BubbleView: ({ bubble }: { bubble: Bubble }) => (
      <div data-testid={original.bubbleKey(bubble)} />
    ),
  };
});

vi.setConfig({ testTimeout: 60_000 });

// The phone pane of the captured session: 874px, 68 rows, the last thirteen
// 300-400px, so the rows a jump to the end drops from the window outweigh the view.
const VIEWPORT = 874;
const COUNT = 68;
const TAIL: Record<number, number> = {
  55: 407,
  56: 407,
  57: 407,
  58: 407,
  59: 300,
  60: 300,
  61: 400,
  62: 400,
  63: 400,
  64: 300,
  65: 300,
  66: 300,
  67: 300,
};

let mounted: MountedTranscript | null = null;
let conversation = 0;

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

async function session({ ios, trailing }: { ios: boolean; trailing: boolean }) {
  conversation += 1;
  mounted = await mountTranscript(
    {
      bubbles: Array.from({ length: COUNT }, (_, index) => user(index)),
      conversationId: `range-${conversation}`,
      header: <div data-testid="hdr" />,
      // The latest-turn spacer a short last reply leaves.
      below: trailing ? <div data-testid="spacer" /> : undefined,
    },
    {
      viewport: VIEWPORT,
      ios,
      layoutOnRemoval: true,
      scrollEnd: true,
      heightOf: (key) => {
        if (key === "hdr") return 186;
        if (key === "spacer") return 148;
        if (!key.startsWith("user:m-")) return undefined;
        return TAIL[Number(key.slice("user:m-".length))] ?? 280;
      },
    },
  );
  await mounted.settle();
  return mounted;
}

/** scrollTop after each of `count` frames, and the pane's writes over them. */
async function track(count: number) {
  const { h, frames } = mounted!;
  const before = h.writes().length;
  const tops: number[] = [];
  for (let frame = 0; frame < count; frame++) {
    // oxlint-disable-next-line no-await-in-loop -- one frame after another
    await frames();
    tops.push(h.pane().scrollTop);
  }
  return { tops, writes: h.writes().length - before };
}

/** Frames where the pane goes back to where it was two frames earlier. */
function flips(tops: number[]): number {
  let count = 0;
  for (let index = 2; index < tops.length; index++) {
    const [a, b, c] = [tops[index - 2]!, tops[index - 1]!, tops[index]!];
    if (Math.abs(a - b) > 1 && Math.abs(a - c) <= 1) count++;
  }
  return count;
}

const CASES = [
  ["desktop", false, true],
  ["ios", true, true],
  ["ios, no trailing spacer", true, false],
] as const;

it.each(CASES)(
  "a reader scrolling up across a range change moves by their scroll alone (%s)",
  async (_name, ios, trailing) => {
    const { h, follow } = await session({ ios, trailing });
    // Visit the rows once, so the scroll below crosses measured heights.
    h.wheel(-1_700);
    await mounted!.settle();
    follow().jumpToLatest();
    await mounted!.settle();
    expect(h.distance()).toBeLessThanOrEqual(1);
    h.wheel(-1_700);
    await mounted!.settle();
    expect(follow().following).toBe(false);
    expect(h.distance()).toBeCloseTo(1_700, 0);
  },
);

it.each(CASES)(
  "Jump to latest from rest, rows taller than the view leaving the window, lands once (%s)",
  async (_name, ios, trailing) => {
    const { h, follow } = await session({ ios, trailing });
    h.wheel(-1_700);
    await mounted!.settle();
    // At rest: no finger, no fling, the gesture long over.
    await mounted!.frames(30);
    const atRest = firstMounted();
    h.clearWrites();
    follow().jumpToLatest();
    const { tops, writes } = await track(60);
    expect({ flips: flips(tops), distance: h.distance(), following: follow().following }).toEqual({
      flips: 0,
      distance: 0,
      following: true,
    });
    expect(writes).toBeLessThanOrEqual(2);
    // The window moved on: rows left its top while the pane sat at the end.
    expect(firstMounted()).toBeGreaterThan(atRest);
  },
);

/** The first row the window mounts. */
const firstMounted = () =>
  Number(mounted!.h.pane().querySelector<HTMLElement>("[data-index]")!.dataset.index);

it.each([
  ["ios 26", false],
  // WebKit with overflow-anchor (iOS 27): core stops the fling before it writes.
  ["ios 27", true],
])(
  "Jump to latest during a fling's tail, across a range change, lands once (%s)",
  async (_name, ios27) => {
    if (ios27) {
      const real = globalThis.CSS;
      vi.stubGlobal("CSS", {
        ...real,
        escape: real.escape,
        supports: (text: string) => text.replace(/\s/g, "") === "overflow-anchor:auto",
      });
    }
    const { h, follow } = await session({ ios: true, trailing: true });
    const atEnd = firstMounted();
    h.touchDown(800);
    h.touchMove(500);
    await mounted!.frames();
    h.touchMove(100);
    h.touchUp();
    // The tail: the pane keeps moving up, slower each frame.
    for (const step of [400, 300, 200, 120, 60, 30, 8, 4]) {
      h.readerScrollsTo(h.pane().scrollTop - step);
      // oxlint-disable-next-line no-await-in-loop -- one frame after another
      await mounted!.frames();
    }
    expect(follow().following).toBe(false);
    expect(firstMounted()).toBeLessThan(atEnd);
    h.clearWrites();
    follow().jumpToLatest();
    const { tops } = await track(90);
    expect({ flips: flips(tops), distance: h.distance(), following: follow().following }).toEqual({
      flips: 0,
      distance: 0,
      following: true,
    });
    expect(firstMounted()).toBe(atEnd);
  },
);
