// Which of the agent's replies on stored open items the signed-in person has
// not seen yet. The server keeps, per person and item, when they last saw the
// item's thread (`/v1/sessions/{id}/open-items/reads`), and counts their own
// replies as seeing it; this browser only reads and writes that record.

import { authenticatedFetch } from "@/lib/identity";
import type { OpenItemReply, StoredOpenItem } from "@/lib/openItems";
import { apiErrorFromResponse } from "@/lib/sessionsApi";

/** When the person last saw each item's thread, by label, in epoch seconds. */
export type OpenItemReads = Readonly<Record<string, number>>;

/** One thread the person has seen, up to the reply shown at `at`. */
export interface OpenItemSeen {
  label: string;
  at: number;
}

export function openItemReadsKey(sessionId: string | undefined) {
  return ["session-open-item-reads", sessionId] as const;
}

function readsUrl(sessionId: string): string {
  return `/v1/sessions/${encodeURIComponent(sessionId)}/open-items/reads`;
}

/**
 * The agent's replies on `item` the person has not seen. A thread they never
 * opened nor replied to has none: the marker follows threads they took part in.
 */
export function unreadAgentReplies(
  item: StoredOpenItem,
  seenAt: number | undefined,
): OpenItemReply[] {
  if (seenAt === undefined) return [];
  return item.replies.filter((reply) => reply.author === "agent" && reply.at > seenAt);
}

/** Items with unread agent replies, by label, with how many each has. */
export function unreadOpenItems(
  items: readonly StoredOpenItem[],
  reads: OpenItemReads,
): Map<string, number> {
  const unread = new Map<string, number>();
  for (const item of items) {
    const count = unreadAgentReplies(item, reads[item.label]).length;
    if (count > 0) unread.set(item.label, count);
  }
  return unread;
}

/** How far a look at `item` sees: its latest reply, or when it was raised. */
function threadSeenThrough(item: StoredOpenItem): number {
  return item.replies.reduce((latest, reply) => Math.max(latest, reply.at), item.created_at);
}

/** What showing `items` records: each thread not yet seen up to its latest reply. */
export function threadsToMark(
  items: readonly StoredOpenItem[],
  reads: OpenItemReads,
): OpenItemSeen[] {
  return items.flatMap((item) => {
    const at = threadSeenThrough(item);
    const seenAt = reads[item.label];
    return seenAt !== undefined && seenAt >= at ? [] : [{ label: item.label, at }];
  });
}

/** Both records in one; a thread's time only moves forward. */
export function mergeReads(reads: OpenItemReads | undefined, more: OpenItemReads): OpenItemReads {
  const merged: Record<string, number> = { ...reads };
  for (const [label, at] of Object.entries(more)) merged[label] = Math.max(merged[label] ?? 0, at);
  return merged;
}

/** `reads` with `seen` added. */
export function withSeen(reads: OpenItemReads | undefined, seen: readonly OpenItemSeen[]) {
  return mergeReads(reads, Object.fromEntries(seen.map((entry) => [entry.label, entry.at])));
}

export async function fetchOpenItemReads(sessionId: string): Promise<OpenItemReads> {
  const response = await authenticatedFetch(readsUrl(sessionId));
  if (!response.ok) throw await apiErrorFromResponse(response);
  return ((await response.json()) as { seen: OpenItemReads }).seen;
}

/** Record threads the person has seen; returns everything they have seen in the session. */
export async function markOpenItemsSeen(
  sessionId: string,
  seen: readonly OpenItemSeen[],
): Promise<OpenItemReads> {
  const response = await authenticatedFetch(readsUrl(sessionId), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ seen }),
  });
  if (!response.ok) throw await apiErrorFromResponse(response);
  return ((await response.json()) as { seen: OpenItemReads }).seen;
}
