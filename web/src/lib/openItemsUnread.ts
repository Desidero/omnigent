// How many open items per session have agent replies the viewer has not
// read, for the sidebar. The updates socket sends the counts
// (`open_items_unread` frames), except for a session whose header is showing:
// its own count is newer, so it sets the session's count while it shows.

import type { QueryClient } from "@tanstack/react-query";

/** Session id to its number of items with unread agent replies; absent is none. */
export type UnreadBySession = Readonly<Record<string, number>>;

export const OPEN_ITEMS_UNREAD_KEY = ["open-items-unread"] as const;

/** The URL query that opens the session's Open items panel on its New replies. */
export const OPEN_ITEMS_QUERY_PARAM = "open-items";
export const NEW_REPLIES_QUERY_VALUE = "new";

const NONE: UnreadBySession = {};

/** `counts` with `changes` applied: each id takes its new count, and zero drops it. */
export function withUnreadCounts(
  counts: UnreadBySession | undefined,
  changes: Readonly<Record<string, number>>,
): UnreadBySession {
  const merged = Object.entries({ ...counts, ...changes });
  return Object.fromEntries(merged.filter(([, count]) => count > 0));
}

function setUnread(queryClient: QueryClient, changes: Readonly<Record<string, number>>): void {
  queryClient.setQueryData<UnreadBySession>(OPEN_ITEMS_UNREAD_KEY, (counts) =>
    withUnreadCounts(counts, changes),
  );
}

// Sessions whose header is showing, and so sets their count.
const shownInHeader = new Set<string>();

/** Apply a frame's counts to the cache, but for sessions whose header sets their own. */
export function applyUnreadFrame(
  queryClient: QueryClient,
  changes: Readonly<Record<string, number>>,
): void {
  const fromSocket = Object.entries(changes).filter(([id]) => !shownInHeader.has(id));
  if (fromSocket.length > 0) setUnread(queryClient, Object.fromEntries(fromSocket));
}

/**
 * While a session's header shows, its count of items with new replies is
 * the sidebar's. Returns the cleanup that hands the count back to the socket.
 */
export function showUnreadInHeader(
  queryClient: QueryClient,
  sessionId: string,
  count: number,
): () => void {
  shownInHeader.add(sessionId);
  setUnread(queryClient, { [sessionId]: count });
  return () => shownInHeader.delete(sessionId);
}

/** Forget the counts of a snapshot's sessions: the frame after it restates any left. */
export function clearUnreadFor(queryClient: QueryClient, sessionIds: readonly string[]): void {
  const counts = queryClient.getQueryData<UnreadBySession>(OPEN_ITEMS_UNREAD_KEY);
  if (!counts || !sessionIds.some((id) => id in counts)) return;
  applyUnreadFrame(queryClient, Object.fromEntries(sessionIds.map((id) => [id, 0])));
}

/** Whether a session other than `exceptId` has items with unread agent replies. */
export function othersHaveUnread(
  counts: UnreadBySession | undefined,
  exceptId: string | undefined,
): boolean {
  return Object.entries(counts ?? NONE).some(([id, count]) => id !== exceptId && count > 0);
}

/** Where a sidebar row leads: the session, on its New replies when it has some. */
export function sessionPathWithUnread(path: string, unread: number): string {
  if (unread === 0) return path;
  return `${path}?${OPEN_ITEMS_QUERY_PARAM}=${NEW_REPLIES_QUERY_VALUE}`;
}
