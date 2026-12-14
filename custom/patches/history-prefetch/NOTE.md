# history-prefetch

Needs: transcript-in-row-anchor
Covers: 65d66e86a0cda2c0

History is read 300 items at a time, and older pages are fetched well
before a scroll-up reaches the top, so paging back through a long
transcript rarely waits. A seeking gesture keeps two pages fetched ahead
from five viewports out; a short window fetches its next page a second
after it opens. One gesture can page in at most 1,200 items with your hands
off. On a phone a fetched page waits for the pane to stop moving before it
lands, so it never stops a fling or snaps a bounce; once one lands at rest,
the next page already in memory lands too, so the next fling runs longer.

- **Turn on:** on by default.
- **Docs:** none (performance).
- **Upstream:** proposed from `fix/history-prefetch` (upstream PR [#13257](https://github.com/omnigent-ai/omnigent/pull/13257)).

## Must hold

- The initial window and every older page (`INITIAL_WINDOW_ITEMS`, `OLDER_HISTORY_PAGE_ITEMS`) are 300 items, within the server's 1,000-item `limit`.
- A scroll-up gesture that brings the pane within the prefetch distance (five viewports, at least 2,400 px) fetches older pages ahead at once; pages land only within the load threshold (2.5 viewports, at least 1,200 px). `loadMoreHistory` lands a fetched page from memory with no second request.
- Two pages are kept fetched ahead of the window top, a page still waiting to land included: each further page is fetched once the one below it has arrived (its top item is the cursor). Each cursor goes on the wire once per window; asking again, or while a page is landing, fetches only what is missing; nothing is fetched once history is exhausted.
- A window that opens (or is rebuilt) with less than the prefetch distance above the reader fetches its next page, one only, 1 s later if the conversation and window are still the same; a window that reaches further up fetches nothing until the reader asks.
- A page fetched for a touch scroll lands only once the pane has settled: no finger on it (the last finger may lift outside the pane, or from a node a re-render removed, any finger's; a new lone finger landing ends an earlier touch whose end was lost), no scroll event for the settle window, and not past either end (with a pixel of slack for fractional offsets). A wheel, key or scrollbar page lands as soon as it arrives.
- After a touch seek's page lands and the seek ends (a row appeared), the next page lands too if it is already in memory, the gesture still asks for older history, budget remains and less than the prefetch distance sits above the reader once the transcript has held its place; it waits for the pane to settle like any touch page, and a topped-up page may only be followed by another page in memory, never by a network seek, even when it folds away. Never for a wheel, key or scrollbar gesture, never with a network wait.
- A page lands only on the window it was fetched for: if the conversation was rebuilt (a new history generation) or its top cursor moved while the page waited, the page is dropped and the loading state cleared; a fetched page is used only for the same cursor and generation, and pages of an earlier generation are discarded.
- A prefetch shows nothing (no rows, no loading row). A failed one is forgotten silently: prefetches leave that cursor alone for 5 s, while the reader's own request fetches it again at once. A page the reader asked for that fails (its own fetch or a prefetch it joined) is fetched once more on its own before scroll-up stops for the window. Fetched pages and a running prefetch are dropped with their conversation; one released and opened again starts afresh, and a landing only forgets the page it took.
- Only a gesture asking for older history prefetches more than the one page above an opened short window: the pane moving on its own or a downward gesture never does. Switching conversations starts a fresh gesture and budget even when both have the same history generation.
- One gesture chains at most 1,200 items beyond its first page (four 300-item pages), counted in items so a larger page size does not raise the bound.

## Key code

- `web/src/lib/sessionsApi.ts`: `INITIAL_WINDOW_ITEMS`, `OLDER_HISTORY_PAGE_ITEMS`
- `web/src/store/chatStore.ts`: `prefetchMoreHistory`, `olderHistoryPageReady`, `olderHistoryPages`, `olderHistoryPage`, `walkOlderHistory`, `HISTORY_PREFETCH_PAGES`, `loadMoreHistory`
- `web/src/components/chat/chatBubbleParts.tsx`: `HistoryAutoLoader`, `historyPrefetchThreshold`, `HISTORY_OPEN_PREFETCH_DELAY_MS`, `topUpTouchRunway`, `prefetchArmedRef`, `whenPaneSettledRef`, `SEEK_ITEMS_PER_GESTURE`

## Tests

- `web/src/store/chatStore.navigation.test.ts` ("reads history 300 items at a time, on open and per older page", "keeps two older pages fetched ahead and lands each from memory", "prefetches only the page beyond one that is still landing", "prefetches a single page when asked for one", "leaves a cursor whose prefetch failed alone until the reader asks for it", "starts afresh for a conversation released and opened again mid-prefetch", the failed-prefetch and in-flight tests after them, "lands an older page on its own retry when the prefetch it joined fails", "stops scroll-up for the window only once its own retry of a page fails too"; "lands a fetched page only once beforeLanding lets it, on the window top it came from"; "does not land a page prefetched for an earlier history window")
- `web/src/pages/ChatPage.historyLoad.test.tsx` ("starts the prefetch farther from the top than a page lands", the three "on open" prefetch tests, "prefetches only for a gesture that asked for older history", "does not carry a gesture into a conversation switched to with the same generation", "lands a page already in memory while a touch seek rests near the top", "ends a touch top-up whose page folds away instead of paging on", "tops up a touch seek only from memory, and never for a wheel", the item budget counts, the "holds a page"/"holds a fetched page" landing tests, "lands a held page when the finger lifts from a node the page removed", "lands a held page when a first finger lifts last from a node the page removed", "lands a held page once a new touch starts, when the last one's end was lost")
- `tests/e2e_ui/mobile/test_touch_drag_bounded_history_paging.py::test_one_touch_drag_loads_bounded_history`
