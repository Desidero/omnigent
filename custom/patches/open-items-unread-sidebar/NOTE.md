# open-items-unread-sidebar

Needs: open-items-unread
Covers: 32a03a5bf55b6c1c

Shows, from the session list, which sessions have agent replies on open
items you have not read. A sidebar row with such items carries a small blue
dot after its title (how many in its tooltip), left off the open session's
row, and opens the session on its chat like any row; the collapsed
sidebar's button (the phone's menu button) has a blue dot while any other
session has some. The server keeps
each item's last agent reply time in plain beside its (maybe encrypted)
replies, records a person's own replies as reads, and counts per session in
SQL: `GET /v1/open-items/unread` and `open_items_unread` frames on
`WS /v1/sessions/updates`.

- **Turn on:** on by default with `open-items-unread`, on a server that
  stores open items.
- **Docs:** [Open items](../open-items.md) (New replies in the sidebar;
  HTTP API).
- **Upstream:** not proposed yet; it follows
  https://github.com/omnigent-ai/omnigent/issues/14639, like the store.

## Must hold

- `last_agent_reply_at` moves on every agent reply and a fork copies it with the item; `open_items0005` adds it and fills it from stored replies, skipping (not failing on) outcomes it cannot open, and records each person's past replies as reads without moving a read back.
- A person's reply through `PATCH …/open-items` or `…/replies` records their read up to it, in the same write.
- A session's count is its items whose last agent reply is newer than the person's read; items never seen nor replied to count for nothing, as in the header.
- `GET /v1/open-items/unread` answers only sessions the caller can read, zeros included, at most 500.
- The updates stream sends counts only after a snapshot (sessions with some) and when a count changes; a quiet stream stays quiet, and a failed count never breaks the stream.
- The web drops a snapshot's sessions' counts until a frame restates them; while a session's header shows, its count is the row's and frames for it are ignored.
- A row with new replies shows a dot the size of its unseen-messages dot, its count only in the name and tooltip, and none on the active session's row; it links to plain `/c/<id>`, and opening a session never opens the Open items panel by itself.
- The row dot and button dot use `session-active` blue and live in `OpenItemsUnread.tsx`.

## Key code

- `omnigent/stores/open_items_store.py`: `last_agent_reply_at`, `_see`, `unread_counts`, `copy_open_items_for_fork`
- `omnigent/stores/open_items_migrations/open_items0005_last_agent_reply.py`
- `omnigent/server/open_items.py`: `count_unread_open_items`, `UnreadFrames`, `_readable`
- `omnigent/server/routes/sessions/routes_core.py`: `unread_frames`
- `web/src/lib/openItemsUnread.ts`: `applyUnreadFrame`, `clearUnreadFor`, `showUnreadInHeader`
- `web/src/hooks/useOpenItemsUnread.ts`: `useSessionUnreadThreads`, `useOtherSessionsHaveUnread`, `useShowUnreadInHeader`
- `web/src/hooks/SessionUpdatesProvider.tsx`: `open_items_unread`, `clearUnreadFor`
- `web/src/components/chat/OpenItemsUnread.tsx`: `SidebarUnreadDot`, `SidebarButtonDot`
- `web/src/shell/Sidebar.tsx`: `SidebarUnreadDot`
- `web/src/shell/SidebarOpenButton.tsx`: `SidebarButtonDot`
- `web/src/components/chat/SessionItemsButton.tsx`: `useShowUnreadInHeader`

## Tests

- `tests/stores/test_open_items_store.py::test_unread_counts_threads_with_agent_replies_after_each_person_last_looked`
- `tests/stores/test_open_items_store.py::test_the_upgrade_fills_in_agent_reply_times_and_people_s_own_replies_as_reads`
- `tests/server/routes/test_open_items_routes.py::test_unread_counts_cover_readable_sessions_and_the_updates_frames_say_what_changed`
- `tests/server/routes/test_session_updates_ws.py::test_unread_agent_replies_reach_the_stream_as_counts`
- `web/src/lib/openItemsUnread.test.ts`
- `web/src/shell/Sidebar.openItemsUnread.test.tsx`
- `web/src/shell/SidebarOpenButton.test.tsx`
- `web/src/canvas/CanvasWorkspace.test.tsx`: renders the sidebar button inside a query client, as the app does
- `web/src/components/chat/StoredOpenItemsPanel.test.tsx`
