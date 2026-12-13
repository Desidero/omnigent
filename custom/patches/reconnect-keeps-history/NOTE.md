# reconnect-keeps-history

Needs: lean-history-items, transcript-hold-position
Covers: d27fea4f3c1ddf80

Scrolled up in a conversation when the connection drops, you keep the
history you were reading: after a long gap the client reads back far enough
to reach what it had, instead of replacing everything with the newest 100
items.

- **Turn on:** on by default.
- **Docs:** none (fix).
- **Upstream:** proposed from `fix/reconnect-keeps-history`.

## Must hold

- While the transcript last saved its reader away from the end (checked again for every page, so a reader who scrolls up meanwhile counts), a reconnect whose gap outruns the four small backfill pages keeps reading back in older-history pages until it reaches the loaded items, up to about 1,000 items; the loaded history and its cursor stay as they were.
- A reader at the end, a conversation with nothing loaded, or a gap past that bound re-hydrates the newest window as before. At most the 24 most recently noted conversations count as away, as many as the transcript keeps saved views for.

## Key code

- `web/src/store/chatStore.ts`: `reconcileOnReconnect`, `RECONNECT_BACKFILL_MAX_ITEMS`
- `web/src/lib/readerPlace.ts`: `noteReaderAwayFromEnd`, `isReaderAwayFromEnd`
- `web/src/components/chat/Transcript.tsx`: `VirtualBubbleList`

## Tests

- `web/src/store/chatStore.test.ts` ("keeps loaded history when a reconnect gap outruns the small backfill pages", "keeps loaded history when the reader leaves the end while a reconnect backfills")
- `web/src/lib/readerPlace.test.ts` ("remembers as many conversations as the transcript keeps views for")
