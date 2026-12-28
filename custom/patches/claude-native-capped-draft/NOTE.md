# claude-native-capped-draft

Needs: none
Covers: 5e135e91a50a5142

In a short terminal a long message to Claude could be pasted but never sent: the
input box was cut off at the bottom, Omnigent no longer recognised it, and the
next message erased the text. The cut-off box is now recognised, and a message
that stays in it is reported as not delivered.

- **Turn on:** always on. Needs updated hosts.
- **Docs:** none (fix).
- **Upstream:** to be proposed from `fix/clipped-capped-composer`; not drafted yet.

## Must hold

- A dialog, or a normal box, is never read as a cut-off draft.
- When only the middle of the draft shows, one Enter goes out, never a second, and delivery counts only once the draft has left the box.

## Key code

- `omnigent/harnesses/claude_native/bridge.py`: `_scrolled_box_rows`, `_scrolled_box_clears`, `_paste_and_submit`

## Tests

- `tests/harnesses/claude_native/test_claude_native_bridge.py::test_a_message_overflowing_a_capped_input_box_is_delivered`
- `tests/harnesses/claude_native/test_claude_native_bridge.py::test_composer_box_reads_a_capped_draft_cut_off_above_its_closing_rule`
- `tests/harnesses/claude_native/test_claude_native_bridge.py::test_a_capped_message_whose_end_is_cut_off_is_still_submitted`
- `tests/harnesses/claude_native/test_claude_native_bridge.py::test_a_capped_message_whose_end_is_cut_off_is_reported_when_its_enter_is_swallowed`
