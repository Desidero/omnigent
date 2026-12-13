import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { changedAboveReader, innerAnchorAt } from "./transcriptInRowAnchor";

describe("inner anchor inside a row taller than the view", () => {
  const textRects = new Map<Node, { top: number; height: number }>();
  const rect = (top: number, height: number) =>
    ({ top, bottom: top + height, height, left: 0, right: 600, width: 600 }) as DOMRect;
  beforeEach(() => {
    // jsdom has no layout: a range over a text node reports the box the test gave it.
    vi.spyOn(document, "createRange").mockImplementation(() => {
      let selected: Node | null = null;
      return {
        selectNodeContents: (node: Node) => {
          selected = node;
        },
        getBoundingClientRect: () => {
          const given = selected ? textRects.get(selected) : undefined;
          return given ? rect(given.top, given.height) : rect(0, 0);
        },
      } as unknown as Range;
    });
  });
  afterEach(() => {
    textRects.clear();
    vi.restoreAllMocks();
  });

  /** An element laid out at [top, top + height) in viewport coordinates. */
  function box(tag: string, top: number, height: number, ...children: Node[]) {
    const element = document.createElement(tag);
    for (const child of children) element.append(child);
    element.getBoundingClientRect = () => rect(top, height);
    return element;
  }
  function text(value: string, top: number, height: number) {
    const node = document.createTextNode(value);
    textRects.set(node, { top, height });
    return node;
  }

  it("descends through blocks to the one at the top of the view", () => {
    const second = box("p", 0, 400);
    const row = box("div", -1_000, 2_000, box("div", -1_000, 2_000, box("p", -1_000, 900), second));
    expect(innerAnchorAt(row, 50)).toBe(second);
  });

  it("anchors the text the reader is in, not an inline element below the reading point", () => {
    const reading = text("Long text the reader is in the middle of ", -500, 1_100);
    const paragraph = box("p", -500, 1_400, reading, box("img", 600, 200));
    const row = box("div", -1_000, 3_000, box("p", -1_000, 480), paragraph);
    expect(innerAnchorAt(row, 50)).toBe(reading);
  });

  it("anchors the text after an inline element above the reading point", () => {
    const reading = text("Several screens of text after the image", -300, 2_000);
    const paragraph = box(
      "p",
      -900,
      2_600,
      text("Intro ", -900, 20),
      box("img", -880, 580),
      reading,
    );
    const row = box("div", -1_000, 3_000, paragraph);
    expect(innerAnchorAt(row, 50)).toBe(reading);
  });

  it.each([
    ["moved with the whole change", 300, 300, true],
    ["moved by half of it", 150, 300, true],
    ["moved by less than half", 100, 300, false],
    ["did not move (the change is below)", 0, 300, false],
    ["moved against the change", -300, 300, false],
  ])("counts a change as above the reader when the anchor %s", (_name, shift, delta, above) => {
    let nodeTop = -100;
    const node = box("p", 0, 100);
    node.getBoundingClientRect = () => rect(nodeTop, 100);
    const row = box("div", -1_000, 3_000, node);
    document.body.append(row);
    const anchor = { key: "row", row, node, offset: nodeTop + 1_000 };
    nodeTop += shift;
    expect(changedAboveReader(anchor, delta)).toBe(above);
    row.remove();
  });
});
