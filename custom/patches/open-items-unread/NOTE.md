# open-items-unread

Needs: open-items-answers, open-items-filters
Covers: 14fbe4d5b88a9406

Shows when the agent has answered in an item's thread and you have not read
it yet. The server keeps, per person and item, when they last saw the thread
(own replies count). While any item has a newer agent reply, the header's
open-items count turns blue (an empty blue dot when nothing is open).
The Open items panel leads with those items under **New replies** (dot, bold
title), offers a **New** chip and **Mark all read**, and their chat chips
get a corner dot. Expanding the row or opening the card marks it read, with
a **New** rule over its new replies until it folds or closes.

- **Turn on:** on by default with `open-items-answers` and
  `open-items-filters`, on a server that stores open items.
- **Docs:** [Open items](../open-items.md) (New replies; HTTP API).
- **Upstream:** not proposed yet; it follows
  https://github.com/omnigent-ai/omnigent/issues/14639, like the store.

## Must hold

- Read state is per person (`"local"` in single-user mode) and per item, kept in the `open_items` side store (`open_items_reads`); a time only moves forward, is capped at the server's clock, and labels the session lacks are skipped. Deleting a session deletes it; a fork that copies an item copies its read state, so a copied thread is not new again.
- `GET …/open-items/reads` counts the caller's own replies as seeing the thread up to them; reading and marking need only read access, and marking publishes no event.
- An item is unread when the agent replied after the person last saw its thread; a thread the person never opened nor replied to is never unread, and the person's own replies never are.
- The header button has one badge: the open count, blue while any item is unread (an empty blue dot in its place when none is open) and pulsing once when the number of new replies grows; no second dot. The button's name and tooltip say "N new replies".
- Unread items lead the panel under New replies in every grouping and leave their usual group; the New chip keeps only them and counts them under the other chips. An item expanded while new stays under New replies, marked, until it is folded.
- A chat chip of an unread stored item carries a corner dot and says "new reply" in its name.
- Expanding an item's row or opening its card (a click; a hover preview only highlights) marks its thread read up to its latest reply (or when it was raised, so a later agent reply shows); its replies newer than before it opened stay highlighted under a New rule while it stays open, and replies arriving meanwhile are marked read too.
- Marking shows at once in the browser; a failed write only warns in the console, and the next read brings the marker back. Read state is read again with the item list (`refreshStoredOpenItems`) and when the window regains focus.
- The look (header dot, row dot, chip dot, New rule, reply highlight, New chip) lives only in `OpenItemsUnread.tsx`, in the `session-active` blue: amber stays the latest reply's and the drafts' colour.

## Key code

- `omnigent/stores/open_items_store.py`: `SqlOpenItemRead`, `mark_seen`, `seen`, `delete_open_items_batch`, `copy_open_items_for_fork`
- `omnigent/stores/open_items_migrations/open_items0004_reads.py`
- `omnigent/entities/open_items.py`: `seen_with_own_replies`
- `omnigent/server/open_items.py`: `list_open_item_reads`, `mark_open_items_read`, `OpenItemsSeenRequest`
- `web/src/lib/openItemReads.ts`: `unreadAgentReplies`, `unreadOpenItems`, `threadsToMark`, `mergeReads`
- `web/src/hooks/useOpenItemReads.ts`: `useOpenItemReads`, `useMarkOpenItemsSeen`, `useUnreadOpenItems`, `useSeenThread`
- `web/src/components/chat/OpenItemsUnread.tsx`: `OpenItemsBadge`, `UnreadRowDot`, `UnreadChipDot`, `NewRepliesDivider`, `threadReplyClass`, `newFilterChipClass`
- `web/src/lib/openItemFilters.ts`: `NEW_REPLIES_GROUP`, `groupOpenItemRows`, `filterOpenItemRows`, `openItemFacetCounts`
- `web/src/components/chat/SessionItemsButton.tsx`: `OpenItemsBadge`, `newRepliesText`
- `web/src/components/chat/StoredOpenItemsPanel.tsx`: `UnreadRowDot`, `useSeenThread`, `expandedWhileNew`, `MARK_ALL_READ_LABEL`
- `web/src/components/chat/StoredItemThread.tsx`: `NewRepliesDivider`, `unreadAgentReplies`
- `web/src/components/blocks/ChatMarkdown.tsx`: `useSeenThread`, `UnreadChipDot`, `pinned`
- `web/src/lib/openItems.ts`: `refreshStoredOpenItems`

## Tests

- `tests/stores/test_open_items_store.py::test_seen_threads_are_kept_per_person_and_only_move_forward`
- `tests/stores/test_open_items_store.py::test_a_person_s_own_reply_counts_as_seeing_the_thread`
- `tests/stores/test_open_items_store.py::test_the_reads_table_comes_with_the_store_and_a_downgrade_drops_it`
- `tests/server/routes/test_open_items_routes.py::test_each_reader_marks_threads_seen_and_their_own_replies_count`
- `web/src/lib/openItemReads.test.ts`
- `web/src/lib/openItemFilters.test.ts`
- `web/src/hooks/useOpenItemReads.test.tsx`
- `web/src/components/chat/OpenItemsUnread.test.tsx`
- `web/src/components/chat/StoredOpenItemsPanel.test.tsx`
- `web/src/components/blocks/ChatMarkdown.storedItems.test.tsx`
