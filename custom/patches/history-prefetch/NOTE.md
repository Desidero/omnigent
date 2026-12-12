# history-prefetch

Needs: none
Covers: edcb5cc1104331bd

The next older page of history is fetched as soon as a scroll-up comes near
the top, ahead of the moment it is shown, so paging back through a long
transcript stalls less. One gesture can page in at most 600 items with your
hands off. On a phone a fetched page waits for the pane to stop moving
before it lands, so it never stops a fling or snaps a bounce.

- **Turn on:** on by default.
- **Docs:** none (performance).
- **Upstream:** proposed from `fix/history-prefetch` (upstream PR [#13257](https://github.com/omnigent-ai/omnigent/pull/13257)).

## Must hold

- A scroll-up gesture that brings the pane within the load threshold starts fetching the next older page at once, before the loader decides to land it; `loadMoreHistory` then lands that page from memory with no second request.
- A page fetched for a touch scroll lands only once the pane has settled: no finger on it (the last finger may lift outside the pane), no scroll event for the settle window, and not past either end (with a pixel of slack for fractional offsets). A wheel, key or scrollbar page lands as soon as it arrives.
- A page lands only on the window it was fetched for: if the conversation was rebuilt (a new history generation) or its top cursor moved while the page waited, the page is dropped and the loading state cleared; a prefetched page is used only for the same cursor and generation.
- One page per cursor is ever fetched: a repeat prefetch for the same cursor, one while a page is loading, or one after history is exhausted does nothing.
- A prefetch shows nothing (no rows, no loading row). A failed one is forgotten silently and the reader's own request fetches the page again; a prefetched page is dropped with its conversation.
- Only a gesture asking for older history prefetches: opening a conversation, the pane moving on its own or a downward gesture never does. Switching conversations starts a fresh gesture and budget even when both have the same history generation.
- One gesture chains at most 600 items beyond its first page (six 100-item pages), counted in items so a larger page size does not raise the bound.

## Key code

- `web/src/store/chatStore.ts`: `prefetchMoreHistory`, `prefetchedHistoryPages`, `fetchOlderHistoryPage`, `loadMoreHistory`
- `web/src/components/chat/chatBubbleParts.tsx`: `HistoryAutoLoader`, `prefetchArmedRef`, `whenPaneSettledRef`, `SEEK_ITEMS_PER_GESTURE`

## Tests

- `web/src/store/chatStore.navigation.test.ts` ("lands a prefetched page from memory and never fetches the same cursor twice", and the two tests after it; "lands a fetched page only once beforeLanding lets it, on the window top it came from"; "does not land a page prefetched for an earlier history window")
- `web/src/pages/ChatPage.historyLoad.test.tsx` ("prefetches only for a gesture that asked for older history", "does not carry a gesture into a conversation switched to with the same generation", the item budget counts, and the "holds a page"/"holds a fetched page" landing tests)
- `tests/e2e_ui/mobile/test_touch_drag_bounded_history_paging.py::test_one_touch_drag_loads_bounded_history`
