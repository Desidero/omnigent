# reconnect-keeps-history

Needs: lean-history-items, transcript-hold-position
Covers: 47b194b9ea724ed8

Scrolled up in a conversation when the connection drops, you keep the
history you were reading: after a long gap the client reads back far enough
to reach what it had, instead of replacing everything with the newest
window of items.

- **Turn on:** on by default.
- **Docs:** none (fix).
- **Upstream:** proposed from `fix/reconnect-keeps-history`.

## Must hold

- While the transcript last saved its reader away from the end (checked again for every page and once the fresh window has loaded, so a reader who scrolls up meanwhile counts), a reconnect whose gap outruns the four small backfill pages keeps reading back in older-history pages until it reaches the loaded items, stopping once it has read 1,000 items (the page that crosses that finishes); the loaded history and its cursor stay as they were.
- A reader at the end, a conversation with nothing loaded, or a gap past that bound re-hydrates the newest window as before. The record covers the 24 conversations most recently saved, as the transcript's saved views do.

## Key code

- `web/src/store/chatStore.ts`: `reconcileOnReconnect`, `RECONNECT_BACKFILL_MAX_ITEMS`
- `web/src/lib/readerPlace.ts`: `noteReaderAwayFromEnd`, `isReaderAwayFromEnd`
- `web/src/components/chat/Transcript.tsx`: `VirtualBubbleList`

## Tests

- `web/src/store/chatStore.test.ts` ("keeps loaded history when a reconnect gap outruns the small backfill pages", "keeps loaded history when the reader leaves the end while a reconnect backfills", "keeps loaded history when the reader leaves the end while the fresh window loads")
- `web/src/lib/readerPlace.test.ts` ("remembers as many conversations as the transcript keeps views for")
