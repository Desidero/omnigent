# chat-item-comments

Needs: chat-item-labels, queue-combine
Covers: 843303bcef2748cf

Reply to labelled items in their cards, like comments on a document, and send
the replies together as one structured message the agent answers item by item.
A reply typed in an item's card is saved as a comment draft as it is typed and
shows there as pending; the composer's one send button takes the drafts along
with the typed message, or alone, and shows a bookmark and their count while it
does; commands and `!` shell inputs go alone.

- **Turn on:** on by default; type in the **Reply** box of an item's card.
- **Docs:** [Item labels in chat](../chat-item-labels.md) (Comment on items).
- **Upstream:** not proposed yet: there is no upstream issue or pull request.
  It is prepared on `feat/chat-item-comments`, to go up together with the
  labelled-items renderer of `chat-item-labels`.

## Must hold

- An item's card ends with a reply box, kept at the bottom of the card as it scrolls; what is typed there is saved as that item's draft as it is typed (closing the card keeps it). Reply or Mod+Enter leaves it pending (with Edit and Delete) and closes the card, focus back on the chip; elsewhere (`onDone` unset) the box stays. The box scrolls into view when focused and as a phone keyboard resizes the viewport; while a phone keyboard is up (WebKit's visual viewport, or the iOS app's reported keyboard), the card fits the visible band and moves into it, so the box and its buttons are never under the keyboard. The move shifts Radix's popper wrapper, so the phone card's glass background (a sibling of the content in that wrapper) moves with the text; the reply section's backing is opaque and covers the card's bottom padding, so the thread never shows through or under it.
- A mouse click or key that opens the card, or pins its hover preview, focuses the reply box; a touch or pen tap and a hover preview never do, so a phone keyboard stays down.
- The card's paperclip puts the composer in comment mode for that item (for files, pastes and tags): what was typed is set aside, and Enter saves the comment as a draft in the tray and never sends.
- Outside comment mode the composer's send, its only send button, sends every draft and the typed message (as a `#### General` section) as one user message through the normal send path, so it queues like any message, and Mod+Enter with Always steer on queues it behind the turn; with nothing typed it sends just the drafts. Upstream's Interrupt and send stops the running turn when drafts go along too. Sections follow the order the items were defined, and comments are numbered only when an item has several.
- A slash command, skill or `!` shell input goes alone and leaves the drafts in the tray. The tray has no send button. A command picked from the `/model` list goes alone too, and the list stays closed in comment mode.
- While a send takes drafts along (never for a command, Save comment or Interrupt), Send grows left of its fixed arrow with a bookmark and the draft count (`99+` at most), `+` first when the typed message goes too, and is still one button named "Send 3 item replies" / "Send message and 3 item replies". While the send is prepared it keeps a spinner and the count and `+` it started with, whatever is typed meanwhile. On phones the collapsed input's right reservation (`--composer-compact-end`) grows by the button's extra width.
- Sent comments are stored nowhere new: the label index parses them back out of user messages, so `parseItemCommentMessage` must read what `buildItemCommentMessage` writes. A comment heading counts as a mention but leaves the item open or closed as it was.
- Drafts stay in the browser (localStorage per session, synced between tabs, attachment bytes in IndexedDB). Submitted drafts are kept until the message posts; a cancelled, edited, failed or orphaned send puts them back as drafts.
- **Combine** never merges a queued item-comment message, whose tracking matches the exact text it was sent with, and moves nothing across it.
- Web only, with no server, protocol or schema change, apart from the reply rule added to the item-label instruction: answer each commented item by its label, and a comment on a closed item does not reopen it.

## Key code

- `web/src/lib/itemComments.ts`: `buildItemCommentMessage`, `parseItemCommentMessage`, `scanItemLabelSource`
- `web/src/hooks/useItemCommentMode.ts`: `useItemCommentMode`, `itemCommentSubmissionFate`
- `web/src/lib/itemCommentDrafts.ts`: `markItemCommentsSubmitted`, `completeItemCommentSubmission`, `restoreItemCommentSubmission`
- `web/src/pages/ChatPage.tsx`: `sendsWithoutCommentDrafts`
- `web/src/components/composer/ItemCommentTray.tsx`: `ItemCommentTray`, `ItemCommentModeHeader`, `ItemReplySendSummary`
- `web/src/components/composer/ChatComposer.tsx`: `ComposerSendButton`
- `web/src/index.css`: `data-item-reply-count`
- `web/src/components/chat/ItemReplyBox.tsx`: `ItemReplyBox`
- `web/src/hooks/usePopoverAboveKeyboard.ts`: `usePopoverAboveKeyboard`, `keyboardVisibleBand`, `popoverShiftIntoBand`

## Tests

- `web/src/lib/itemComments.test.ts`
- `web/src/hooks/useItemCommentMode.test.tsx`
- `web/src/pages/ChatPage.composer.test.tsx`
- `web/src/components/composer/ItemCommentTray.test.tsx`
- `web/src/lib/itemCommentDrafts.test.ts`
- `web/src/components/chat/ItemReplyBox.test.tsx`
- `web/src/hooks/usePopoverAboveKeyboard.test.tsx`
- `web/src/components/blocks/ChatMarkdown.itemLabels.test.tsx`
- `tests/e2e_ui/chat/test_item_label_chips.py::test_item_comments_submit_together_and_thread_in_popover`
