import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  noteSpaceFrameOnScreen,
  onSpaceItemRequest,
  openItemInShownSpace,
  parseSpaceItem,
  requestSpaceItem,
  takeSpaceItem,
} from "./spaceItemLinks";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  requestSpaceItem("board", null);
  vi.useRealTimers();
});

describe("links to one item in a space", () => {
  it("reads an item as the record ID it names", () => {
    expect(parseSpaceItem("N7")).toBe("n7");
    for (const value of [null, undefined, "", "a b", "-a", "../x", "a".repeat(65)]) {
      expect(parseSpaceItem(value)).toBeNull();
    }
  });

  it("gives the item to a frame of its own space, once", () => {
    requestSpaceItem("board", "n7");
    expect(takeSpaceItem("other")).toBeNull();
    expect(takeSpaceItem("board")).toBe("n7");
    expect(takeSpaceItem("board")).toBeNull();
  });

  it("forgets a waiting item when the space is opened without one", () => {
    requestSpaceItem("board", "n7");
    requestSpaceItem("board", null);
    expect(takeSpaceItem("board")).toBeNull();
  });

  it("drops an item no frame took for a minute", () => {
    requestSpaceItem("board", "n7");
    vi.advanceTimersByTime(60_000);
    expect(takeSpaceItem("board")).toBeNull();
  });

  it("opens the item in place only while its space is on screen", () => {
    const asked = vi.fn();
    const stop = onSpaceItemRequest(asked);
    expect(openItemInShownSpace("/space/board?item=n7")).toBe(false);
    const leave = noteSpaceFrameOnScreen("board");
    expect(openItemInShownSpace("/space/board")).toBe(false);
    expect(openItemInShownSpace("/space/other?item=n7")).toBe(false);
    expect(openItemInShownSpace("/space/board?item=n7")).toBe(true);
    vi.runAllTimers();
    expect(asked).toHaveBeenCalled();
    expect(takeSpaceItem("board")).toBe("n7");
    leave();
    expect(openItemInShownSpace("/space/board?item=n8")).toBe(false);
    stop();
  });
});
