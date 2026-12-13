import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { type ScrollHarness, createScrollHarness } from "./scrollHarness";

let active: ScrollHarness | null = null;

afterEach(() => {
  cleanup();
  active?.dispose();
  active = null;
});

function pane(blocks: { id: string; height: number }[], viewport = 500) {
  const heights = new Map(blocks.map((block) => [block.id, block.height]));
  const harness = createScrollHarness({ viewport, heightOf: (key) => heights.get(key) });
  active = harness;
  render(
    <div role="log">
      <div>
        <div style={{ paddingTop: 20, rowGap: 10 }}>
          {blocks.map((block) => (
            <div key={block.id} data-testid={block.id} />
          ))}
        </div>
      </div>
    </div>,
  );
  return { harness, heights };
}

describe("scroll harness", () => {
  it("lays blocks out in document order, counting padding and gaps once", () => {
    const { harness } = pane([
      { id: "a", height: 300 },
      { id: "b", height: 400 },
    ]);
    const el = harness.pane();
    expect(el.scrollHeight).toBe(20 + 300 + 10 + 400);
    expect(el.clientHeight).toBe(500);
    expect(harness.viewportTop("b")).toBe(20 + 300 + 10);
    harness.readerScrollsTo(100);
    expect(harness.viewportTop("b")).toBe(230);
    expect(harness.pane().querySelector('[data-testid="b"]')!.getBoundingClientRect().top).toBe(
      230,
    );
  });

  it("clamps scrollTop to the scroll range and queues one scroll event per frame", () => {
    const { harness } = pane([{ id: "a", height: 1_000 }]);
    const el = harness.pane();
    const events: number[] = [];
    el.addEventListener("scroll", () => events.push(el.scrollTop));
    el.scrollTop = 5_000;
    expect(el.scrollTop).toBe(520);
    el.scrollTop = 400;
    harness.frame();
    expect(events).toEqual([400]);
    // A shrink clamps the position at layout and reports it as a scroll.
    harness.setHeight("a", 700);
    harness.frame();
    expect(el.scrollTop).toBe(220);
    harness.frame();
    expect(events).toEqual([400, 220]);
    expect(harness.writes().map((write) => write.top)).toEqual([5_000, 400]);
  });

  it("runs scroll events, then animation frames, then resize observations", () => {
    const { harness } = pane([{ id: "a", height: 1_000 }]);
    const el = harness.pane();
    const order: string[] = [];
    const observer = new ResizeObserver(() => order.push("resize"));
    observer.observe(el.firstElementChild!);
    harness.frame();
    order.length = 0;
    el.addEventListener("scroll", () => {
      order.push("scroll");
      requestAnimationFrame(() => order.push("frame"));
    });
    harness.readerScrollsTo(100);
    harness.setHeight("a", 1_100);
    harness.frame();
    expect(order).toEqual(["scroll", "frame", "resize"]);
  });

  it("repeats observations deeper than the last round in the same frame, the rest next frame", () => {
    const { harness } = pane([{ id: "a", height: 600 }]);
    const block = harness.pane().querySelector<HTMLElement>('[data-testid="a"]')!;
    const seen: number[] = [];
    let grewFromPane = false;
    new ResizeObserver(() => {
      if (grewFromPane) return;
      grewFromPane = true;
      harness.setHeight("a", 700);
    }).observe(harness.pane());
    new ResizeObserver((entries) => {
      const height = entries[0]!.contentRect.height;
      seen.push(height);
      if (height === 700) harness.setHeight("a", 800);
    }).observe(block);
    harness.frame();
    // The block is deeper than the pane, so its growth is seen again; its own waits.
    expect(seen).toEqual([600, 700]);
    harness.frame();
    expect(seen).toEqual([600, 700, 800]);
  });

  it("records a script write during a touch in iOS mode", () => {
    const heights = new Map([["a", 2_000]]);
    const harness = createScrollHarness({
      viewport: 500,
      ios: true,
      heightOf: (key) => heights.get(key),
    });
    active = harness;
    render(
      <div role="log">
        <div>
          <div data-testid="a" />
        </div>
      </div>,
    );
    expect(navigator.userAgent).toContain("iPhone");
    harness.touchDown(300);
    harness.touchMove(200);
    expect(harness.writes()).toEqual([]);
    harness.pane().scrollTop = 0;
    harness.touchUp();
    harness.pane().scrollTop = 50;
    expect(harness.writes()).toEqual([
      { top: 0, duringTouch: true },
      { top: 50, duringTouch: false },
    ]);
  });
});
