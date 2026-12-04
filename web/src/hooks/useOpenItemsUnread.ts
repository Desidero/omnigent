// The sidebar's counts of items with agent replies the viewer has not read.

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useActiveConversationId } from "@/hooks/useActiveConversationId";
import {
  OPEN_ITEMS_UNREAD_KEY,
  othersHaveUnread,
  showUnreadInHeader,
  type UnreadBySession,
} from "@/lib/openItemsUnread";

const NONE: UnreadBySession = {};

// Only frames and the open session's header fill the cache, so it never fetches.
function useUnreadCounts<T>(select: (counts: UnreadBySession) => T): T {
  const { data } = useQuery({
    queryKey: OPEN_ITEMS_UNREAD_KEY,
    queryFn: () => NONE,
    enabled: false,
    staleTime: Infinity,
    select,
  });
  return data ?? select(NONE);
}

/** How many of the session's items have agent replies the viewer has not read. */
export function useSessionUnreadThreads(sessionId: string): number {
  return useUnreadCounts((counts) => counts[sessionId] ?? 0);
}

/** Whether a session other than the open one has items with unread agent replies. */
export function useOtherSessionsHaveUnread(): boolean {
  const activeId = useActiveConversationId();
  return useUnreadCounts((counts) => othersHaveUnread(counts, activeId));
}

/** Give the sidebar the open session's own count while its header shows. */
export function useShowUnreadInHeader(sessionId: string | null | undefined, count: number): void {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!sessionId) return;
    return showUnreadInHeader(queryClient, sessionId, count);
  }, [queryClient, sessionId, count]);
}
