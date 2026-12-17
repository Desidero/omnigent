# open-items-toggle

Needs: open-items-panel, chat-item-comments
Covers: 1db4e86630347611

A server-wide switch for open items and the item labels under them: the
`open_items` release feature, on by default. Turned off, agents get no item
guidance at all (neither the stored-items instruction nor the text-label one)
and no `sys_open_items_*` tools, the server serves no open-items routes, and
the web shows labels as plain text with no Open items button, bar, chips,
cards or comment drafts. Stored items are kept, so turning it back on
restores everything. Meant for trying another way to track a session's
items without these instructions in every prompt.

- **Turn on:** on by default. **Turn off:** `OMNIGENT_FEATURES=-open_items`
  on the server, then restart it (a host or a CLI launch with the same
  setting drops the tools and guidance too).
- **Docs:** [Open items](../open-items.md#turning-open-items-off),
  [Item labels in chat](../chat-item-labels.md).
- **Upstream:** not proposed: it switches off series that are not upstream.

## Must hold

- With the flag off, `GET /v1/info` reports `open_items: false` and `open_items_disabled: true`, the `/v1/sessions/{id}/open-items` routes answer 404, and the bundle download carries `X-Omnigent-Open-Items: off`.
- A runner given `off`, or with `-open_items` in its own `OMNIGENT_FEATURES`, drops the tools from the agent and its sub-agents and clears `item_guidance`, so no composer (SDK turns, native startup text, devin's preamble) adds `OPEN_ITEMS_INSTRUCTION` or `ITEM_LABEL_INSTRUCTION`. A launch without a spec reads the process's own `OMNIGENT_FEATURES`.
- Older runners read `off` as a server without the store: no tools, text labels kept.
- codex-native pre-approves the three tools only where the host's own flag is on; with only the server off, the session has no such tools.
- In the web, with `open_items_disabled`, the transcript's label index is empty (labels stay text: no chips, cards or reply boxes), the header button, bar and Links list are not rendered, comment mode and its drafts stay out of the composer and its sends, and a queued comment message is shown as text. A server that does not send the field keeps everything on.
- With the flag on, nothing changes: same routes, header values `1`/`0`, instructions and UI as before.
- Nothing stored is deleted or rewritten: items, threads, dismissals and the browser's comment drafts return with the flag.
- With the flag off, startup never opens the open items store, so an upgrade runs none of its migrations or backfills.
- `tool_groups.open_items: false` still gives an agent the text-label instruction (the proactive agent relies on that); only the server or host switch drops both.

## Key code

- `omnigent/server/feature_flags.py`: `OPEN_ITEMS`
- `omnigent/open_items_availability.py`: `OPEN_ITEMS_OFF`, `without_open_items`, `open_items_enabled`
- `omnigent/runtime/prompt.py`: `_item_label_instructions`, `_with_stored_items_guidance`
- `omnigent/spec/types.py`: `item_guidance`
- `omnigent/runner/_entry.py`: `without_open_items`
- `omnigent/runner/native/orchestration.py`: `preamble_spec`
- `omnigent/server/app.py`: `open_items_on`, `open_items_disabled`
- `omnigent/server/routes/sessions/routes_agent.py`: `OPEN_ITEMS_OFF`
- `omnigent/harnesses/codex_native/app_server.py`: `framework_approved_tools`
- `web/src/hooks/useOpenItemsOff.ts`: `useOpenItemsOff`, `NO_ITEM_LABELS`
- `web/src/components/chat/Transcript.tsx`: `openItemsOff`
- `web/src/pages/ChatPage.tsx`: `openItemsOff`
- `web/src/pages/QueuedMessagesStrip.tsx`: `openItemsOff`
- `web/src/lib/capabilities.ts`: `open_items_disabled`

## Tests

- `tests/server/routes/test_open_items_routes.py::test_turning_the_feature_off_hides_it_and_keeps_the_items`
- `tests/runner/test_runner_entry.py::test_runner_drops_open_items_and_all_item_guidance_when_the_feature_is_off`
- `tests/runtime/test_prompt.py::test_open_items_off_on_the_server_leaves_out_every_item_block`
- `tests/runtime/test_prompt.py::test_open_items_off_in_this_process_leaves_out_every_item_block`
- `tests/harnesses/codex_native/app_server/test_session_profiles.py::test_open_items_off_pre_approves_none_of_their_tools`
- `tests/server/test_feature_flags.py`
- `web/src/hooks/useOpenItemsOff.test.tsx`
- `tests/server/routes/test_open_items_routes.py::test_startup_opens_the_store_only_with_the_feature_on`
