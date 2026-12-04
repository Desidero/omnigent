// The signed-in person's read state of a session's stored open items: which
// items have agent replies they have not seen, and marking threads seen as
// they open them. Read again with the item list (`refreshStoredOpenItems`) and
// when the window regains focus, so a thread read on another device clears here.

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useServerInfo } from "@/lib/CapabilitiesContext";
import {
  fetchOpenItemReads,
  markOpenItemsSeen,
  mergeReads,
  openItemReadsKey,
  threadsToMark,
  unreadOpenItems,
  withSeen,
  type OpenItemReads,
} from "@/lib/openItemReads";
import type { StoredOpenItem } from "@/lib/openItems";
import { isTempConvId } from "@/lib/tempConversationId";

const NO_UNREAD: ReadonlyMap<string, number> = new Map();

/** The person's read state, or null without the store or until it loads. */
export function useOpenItemReads(rawSessionId: string | null | undefined): OpenItemReads | null {
  const queryClient = useQueryClient();
  // `useOpenItemsAvailable` inline: its module imports ChatMarkdown, which imports this one.
  const info = useServerInfo();
  const available = info !== "loading" && info.open_items === true;
  const sessionId = rawSessionId && !isTempConvId(rawSessionId) ? rawSessionId : undefined;
  const query = useQuery({
    queryKey: openItemReadsKey(sessionId),
    // Read state only moves forward: a read never undoes a mark still in flight.
    queryFn: async () =>
      mergeReads(
        queryClient.getQueryData<OpenItemReads>(openItemReadsKey(sessionId)),
        await fetchOpenItemReads(sessionId!),
      ),
    enabled: available && sessionId !== undefined,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    retry: 1,
  });
  return available && sessionId !== undefined && query.data ? query.data : null;
}

/**
 * Marks items' threads seen up to their latest reply: at once in this
 * browser, then on the server. A failed write only warns; the marker comes
 * back on the next read.
 */
export function useMarkOpenItemsSeen(
  sessionId: string | null | undefined,
): (items: readonly StoredOpenItem[]) => void {
  const queryClient = useQueryClient();
  return useCallback(
    (items) => {
      if (!sessionId) return;
      const key = openItemReadsKey(sessionId);
      const reads = queryClient.getQueryData<OpenItemReads>(key);
      if (!reads) return;
      const seen = threadsToMark(items, reads);
      if (seen.length === 0) return;
      queryClient.setQueryData<OpenItemReads>(key, (current) => withSeen(current, seen));
      markOpenItemsSeen(sessionId, seen).then(
        (stored) =>
          queryClient.setQueryData<OpenItemReads>(key, (current) => mergeReads(current, stored)),
        (error: unknown) => console.warn("Couldn't mark open items read", error),
      );
    },
    [sessionId, queryClient],
  );
}

/** `stored` items with agent replies the person has not seen, by label, with counts. */
export function useUnreadOpenItems(
  sessionId: string | null | undefined,
  stored: readonly StoredOpenItem[] | null,
): ReadonlyMap<string, number> {
  const reads = useOpenItemReads(sessionId);
  return useMemo(
    () => (stored && reads ? unreadOpenItems(stored, reads) : NO_UNREAD),
    [stored, reads],
  );
}

/**
 * For a shown thread: marks it seen while it is shown and `mark` holds (a
 * hover preview only looks), and returns when it was last seen before it was
 * first shown, so the replies after that stay highlighted until it closes.
 * Undefined for a thread not seen before.
 */
export function useSeenThread(
  sessionId: string | null | undefined,
  item: StoredOpenItem | null | undefined,
  mark = true,
): number | undefined {
  const reads = useOpenItemReads(sessionId);
  const markSeen = useMarkOpenItemsSeen(sessionId);
  const [opened, setOpened] = useState<{ label: string; seenAt: number | undefined } | null>(null);
  useEffect(() => {
    if (!item || reads === null) return;
    // Keep the time from before this mark, so the new replies stay highlighted.
    setOpened((previous) =>
      previous?.label === item.label ? previous : { label: item.label, seenAt: reads[item.label] },
    );
    if (mark) markSeen([item]);
  }, [item, reads, mark, markSeen]);
  return opened && opened.label === item?.label ? opened.seenAt : undefined;
}
