# reconnect-keeps-history

Needs: lean-history-items, transcript-hold-position
Covers: 3a89e39a60cfbdb3

Scrolled up in a conversation when the connection drops, you keep the
history you were reading: after a long gap the client reads back far enough
to reach what it had, instead of replacing everything with the newest 100
items.

- **Turn on:** on by default.
- **Docs:** none (fix).
- **Upstream:** proposed from `fix/reconnect-keeps-history`.

## Must hold

- While the transcript last saved its reader away from the end, a reconnect whose gap outruns the four small backfill pages keeps reading back in older-history pages until it reaches the loaded items, up to about 1,000 items; the loaded history and its cursor stay as they were.
- A reader at the end, a conversation with nothing loaded, or a gap past that bound re-hydrates the newest window as before.

## Key code

- `web/src/store/chatStore.ts`: `reconcileOnReconnect`, `RECONNECT_BACKFILL_MAX_ITEMS`
- `web/src/lib/readerPlace.ts`: `noteReaderAwayFromEnd`, `isReaderAwayFromEnd`
- `web/src/components/chat/Transcript.tsx`: `VirtualBubbleList`

## Tests

- `web/src/store/chatStore.test.ts` ("keeps loaded history when a reconnect gap outruns the small backfill pages")
