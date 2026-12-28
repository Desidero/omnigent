# inert-history-loading

Needs: transcript-in-row-anchor
Covers: 313d50476318e6e5

Loading an older page of history no longer moves the transcript: the row
where pages arrive keeps its place and height for as long as there is older
history, and its spinner shows only when a page is slow, so a page served
from memory flashes nothing. The Jump-to-top pill follows your own scrolling
(wheel, finger, keys, scrollbar) instead of every scroll offset change, so
it no longer blinks while the transcript holds your place.

- **Turn on:** on by default.
- **Docs:** none (fix).
- **Upstream:** proposed from `fix/inert-history-loading`.

## Must hold

- While older history remains, the slot above the list has the same height whether or not a page is loading, so a page starting or finishing moves no row below it; it goes away only once history is exhausted.
- The spinner shows (and spins) only after a page has been loading for 300 ms; a quicker page shows nothing, and the hidden icon does not animate. Screen readers hear "Loading earlier messages…" as soon as a page starts.
- The Jump-to-top pill shows for the reader's own upward input (wheel up, finger moving down the pane, scrollbar drag up, ArrowUp/PageUp/Home/Shift+Space) once the transcript then scrolls (input inside a nested scroller does not count), and hides for downward input or at the bottom; scroll offset changes the transcript makes itself neither show nor hide it. Hover near the top and the linger timeout are unchanged.

## Key code

- `web/src/components/chat/chatBubbleParts.tsx`: `HistoryLoadingIndicator`, `HISTORY_LOADING_REVEAL_MS`, `JumpToTopButton`
- `web/src/components/chat/Transcript.tsx`: `HistoryLoadingIndicator`

## Tests

- `web/src/pages/ChatPage.historyLoad.test.tsx` ("keeps its slot while a page loads, and shows the spinner only for a slow page", "ignores the transcript's own scroll writes while the reader scrolls up", "follows the reader's keys and scrollbar drags", "reveals for the first wheel notch up from the bottom", "does not reveal for a wheel inside a nested scroller", "does not reveal when the reader turns back down right after an upward notch")
