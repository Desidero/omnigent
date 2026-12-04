import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import {
  OPEN_ITEMS_UNREAD_KEY,
  applyUnreadFrame,
  clearUnreadFor,
  othersHaveUnread,
  sessionPathWithUnread,
  showUnreadInHeader,
  withUnreadCounts,
} from "./openItemsUnread";

describe("unread counts per session", () => {
  it("take each frame's counts, a zero dropping the session", () => {
    expect(withUnreadCounts({ a: 1, b: 2 }, { b: 0, c: 3 })).toEqual({ a: 1, c: 3 });
    expect(withUnreadCounts(undefined, { a: 0 })).toEqual({});
  });

  it("let a showing header set its session's count over the socket's", () => {
    const queryClient = new QueryClient();
    const counts = () => queryClient.getQueryData(OPEN_ITEMS_UNREAD_KEY);
    applyUnreadFrame(queryClient, { a: 2, b: 1 });
    const release = showUnreadInHeader(queryClient, "a", 0);
    applyUnreadFrame(queryClient, { a: 2, b: 3 });
    // A snapshot forgets its sessions' counts; the frame after it restates any left.
    clearUnreadFor(queryClient, ["a", "b"]);
    expect(counts()).toEqual({});
    release();
    applyUnreadFrame(queryClient, { a: 1 });
    expect(counts()).toEqual({ a: 1 });
  });

  it("tell whether another session has new replies, and where a row leads", () => {
    expect(othersHaveUnread({ a: 1 }, "a")).toBe(false);
    expect(othersHaveUnread({ a: 1, b: 2 }, "a")).toBe(true);
    expect(othersHaveUnread(undefined, undefined)).toBe(false);
    expect(sessionPathWithUnread("/c/a", 0)).toBe("/c/a");
    expect(sessionPathWithUnread("/c/a", 2)).toBe("/c/a?open-items=new");
  });
});
