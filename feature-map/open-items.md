# Open items

A session's agent creates the questions, risks, findings and follow-ups it raises, and the links it pins, as stored open items with labels the server allocates (`Q7`), and writes each one once in the chat, where the label only points at it. Each item keeps a reply thread: people's comments and the agent's replies. Agents reply to, close, reopen and list items through their tools; people read them over the API and in the Open items panel of the session header, where they may close, reopen and retopic them.

## Sub-features

- `items-raise`: `sys_open_items_raise` allocates labels per session and kind; a retried call gets the same labels; a pinned URL pinned again returns the same item; the agent cannot choose a label.
- `items-update`: `sys_open_items_update` replies on the item's thread, closes with a resolution, reopens, and edits title, detail, topic and links, each label with its own result; a reply alone never closes an item.
- `items-list`: `sys_open_items_list` and `GET /v1/sessions/{id}/open-items` list in label order with status, kind, topic and text filters, counts and topics.
- `items-replies`: a person's replies, recorded with `POST …/open-items/replies` (once per `ref`), mark an open item answered; the agent's reply hands it back as open.
- `items-event`: every write publishes `session.open_items.changed` on the session's stream.
- `items-unavailable`: on a server or host without open items, or an agent with `tool_groups.open_items: false`, there are no tools and the agent gets the text-label instruction.
- `items-delete`: deleting a session deletes its items.
- `items-fork`: a fork gets its source's items as they stand (cut at an earlier message, only those raised by then) and goes on counting from its source's labels; a side chat or an automation run only goes on counting.
- `items-off`: `OMNIGENT_FEATURES=-open_items` on the server turns the feature off: no routes (404), `/v1/info` `open_items: false` and `open_items_disabled: true`, bundle header `X-Omnigent-Open-Items: off` so the runner drops the tools and every item instruction (stored-items and text-label), and the web shows labels as plain text with no button, bar, chips, cards, Links list or comment drafts. Stored items are kept.
- `items-panel`: on a server reporting `open_items`, the header panel, its badge and the chat's chips read the stored list (kept live by the event), with chat-only labels marked as such; without it, they read the chat alone.
- `items-filters`: in the panel, from five items, a search (label, title, detail, topic), status chips with counts, kind and topic chips, and grouping by status, topic or kind (remembered per browser); the view survives closing the panel.
- `items-import`: **Import N from chat** in the panel stores chat-only labels under their own labels (`POST …/open-items/import`, edit access), closed if the chat closed or dismissed them.
- `items-fork-panel`: in a fork, once it stores items, chat-only labels only its copied history mentions are left out of the panel, the badge and the import, and a stored item is anchored at the first message that mentions it after it was raised.
- `items-user-change`: a person with edit access closes (one tap, or with a resolution), reopens and retopics stored items from the panel; the expanded row shows the stored thread.
- `items-comment-replies`: sending a "Comments on N items" message first records each stored item's comments in its thread (once per message), so it shows answered; a failed or slow record never holds or changes the message.
- `items-card`: a stored item's chip opens a card that leads with the stored item (raised time, title, a link item's URL as a link, detail, links), then the store's thread and resolution, each once, then the chat excerpt folded; a chat-only label's chip shows its chat block and offers **Record**.
- `items-reply-in-card`: a stored item's card and its expanded panel row end with a reply box under the thread; typing saves the item's comment draft as it goes, shown under the thread as pending until the composer's send takes it along; in a card the box comes last (after the folded chat excerpt) and stays at the card's bottom, takes focus when a mouse click or key opens or pins the card (never a hover preview, a tap, or a panel row), and Reply closes the card; the box stays in view above a phone keyboard.
- `items-comment-close`: **Comment and close**, chosen per item (beside Reply in the card and the panel row once there is a reply, the comment-mode header card, tray ✓), marks the item's heading `(closed by me)` and, before the message goes, closes it as the user with the comment as its resolution; only on stored items that are not closed.

## How to get to it (user POV)

- Chat: ask an agent with the default tool groups something that leaves it open questions; it calls `sys_open_items_raise`, which shows as a tool row, and writes the items with the returned labels.
- Chat: answer or settle an item; the agent replies and closes it with `sys_open_items_update`.
- API: `GET /v1/sessions/{id}/open-items` with read access; `PATCH` and `POST …/replies` with edit access.
- API: `POST …/open-items/import` with edit access, items with their `label`.
- Web: the bookmark button in the session header (badge = open items) opens the panel; select a row to expand it; ✕ closes a stored item.
- Agent spec: `tool_groups.open_items: false` turns the tools off for that agent.

## Driving it with the repro environment

Preconditions: a local server and runner from this checkout; any harness.

- Store (labels under concurrency, retries, imported labels, caps, close and reopen, reply threads, list filters, session delete, forks, the migration that drops the retired chat notes table): `tests/stores/test_open_items_store.py`. Set `OMNIGENT_TEST_DB_URI` to run it on PostgreSQL or CockroachDB.
- Routes, permissions, the live event, `/v1/info` and the bundle header, and the runner's tool handlers through the real routes: `tests/server/routes/test_open_items_routes.py::test_the_agents_tools_raise_update_and_list_through_the_runner`.
- Answers from comments (web): `web/src/lib/openItemAnswers.test.ts`, `web/src/hooks/useItemCommentMode.test.tsx`; the reply box under the thread: `web/src/components/blocks/ChatMarkdown.storedItems.test.tsx`, `web/src/components/chat/StoredOpenItemsPanel.test.tsx`. Human check: with an open stored item, type a reply in the box under the thread of its chip's card or its expanded panel row, tap **Reply**, close the card, and press the composer's send with nothing typed; the item moves to **Answered** with your text under it, and the badge drops by one. With **Comment and close** on, the row says **closes when sent** before sending and the item moves to **Closed** with your comment as its resolution after. On a phone, opening a card leaves the keyboard down until you tap the box, and the box stays above the keyboard.
- Registration, the native relay and an older server: `tests/runner/test_open_items_tool_dispatch.py`, `tests/runner/test_tool_groups_surface.py`, `tests/runner/test_runner_entry.py::test_runner_keeps_open_items_tools_only_when_the_server_stores_them`.
- Native approval: `tests/native/test_unprompted_tools.py::test_the_open_items_tools_run_unprompted`, and the Codex approval tables in `tests/harnesses/codex_native/app_server/test_session_profiles.py`.
- Feature off: `tests/server/routes/test_open_items_routes.py::test_turning_the_feature_off_hides_it_and_keeps_the_items`, `tests/runner/test_runner_entry.py::test_runner_drops_open_items_and_all_item_guidance_when_the_feature_is_off`, `tests/runtime/test_prompt.py::test_open_items_off_on_the_server_leaves_out_every_item_block`, `web/src/hooks/useOpenItemsOff.test.tsx`. Human check: restart the server with `-open_items` added to `OMNIGENT_FEATURES` and open a session whose chat has `[Q1]` labels: they show as plain text, the header has no bookmark button, and a new session's agent writes no labels. Remove it and restart: the panel lists the stored items as before.
- Instruction text: `tests/runtime/test_prompt.py::test_stored_items_guidance_follows_the_open_items_tool_group`, `::test_stored_items_guidance_names_the_tools_and_never_strikes_labels`.
- Web merge and rows: `web/src/lib/openItems.test.ts`; panel, badge, user changes, search, chips and grouping: `web/src/components/chat/StoredOpenItemsPanel.test.tsx`; filter rules: `web/src/lib/openItemFilters.test.ts`; the live event: `web/src/store/chatStore.openItems.test.ts`.
- Human check (panel): with items raised as above, open the header's bookmark button. Expect the badge to count the open items, each row its stored title, and an answered or closed one under its group. Tap ✕ on one: it moves to **Closed (N)**, the badge drops, its chips in the chat strike through, and `sys_open_items_list` shows it `closed_by: user`. On a server without the store the panel looks as before. With five or more items, type a word from one item's detail: only it remains; pick **By topic**, close and reopen the panel: the grouping and search are kept. On a phone, opening the sheet brings up no keyboard (the search is not focused), and the chip row scrolls sideways without moving the sheet.
- Human check: in a new session, ask the agent to review a small change and list its open questions. Expect one `sys_open_items_raise` tool row and the items written as `[Q1] **Title** detail`. Then `curl -H 'X-Forwarded-Email: <you>' <server>/v1/sessions/<id>/open-items` lists them as `open`. Answer one in chat and ask the agent to close it: expect a `sys_open_items_update` row with a `reply`, and the item `closed` with `closed_by: agent` and the reply in its `replies` in the API. The agent does not strike labels.
- Human check (fork): in a session with stored items, one of them closed, and an older chat-only label, fork it with its history. Expect the fork's panel to list the source's stored items in their states, the badge to count only the open ones, no row for the chat-only label, and the next item the fork's agent raises to take the number after the source's last (`Q4` after `Q3`), its chip and **Show in conversation** pointing at the fork's own message.

## Gotchas

- A stored item closed only through the API shows struck chips; their popover's "Show" goes to the label's latest loaded mention, since no message closed it.
- In a fork made before forks copied items, a stored item whose label the copied chat used for something else is anchored at its own later mention, but chips in the older messages still preview it.
- The pinned Open items bar (a transcript without the session header) reads the merged chip state but keeps its old layout and lists only labels in loaded messages.
- Hosts without the series do not know the `open_items` key in `tool_groups:`, and an agent spec naming it fails to load there.
- A CLI-launched claude-native or codex-native session composes its startup instruction from the local wrapper spec, so it mentions the tools even when the server lacks them; the tools then answer `unavailable`.
- Labels are unique per session, not across a session tree: a child session counts from Q1.
