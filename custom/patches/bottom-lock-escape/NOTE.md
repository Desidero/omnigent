# bottom-lock-escape

Needs: none
Covers: 9ad3b0031f339cc7

Scrolled up while a reply streams, you stay where you are: content shrinking
near the end (a tool group folding) no longer snaps you back to the bottom,
and dragging up with a finger escapes the follow-the-end lock even while the
transcript is resizing, as the mouse wheel already did.

- **Turn on:** on by default.
- **Docs:** none (fix).
- **Upstream:** proposed from `fix/bottom-lock-escape`.

## Must hold

- Once the reader has scrolled away from the end, content shrinking within 70px of the end does not re-lock the transcript to the bottom unless the view really is at the end; what the reader sees stays put.
- An upward touch drag on the transcript escapes the lock even while a resize is pending; a drag inside a nested scroller that can still scroll up does not count.
- Scrolling back to the end by hand, or Jump to latest, follows the end again as before.

## Key code

- `web/src/components/ai-elements/conversation.tsx`: `guardReaderEscape`, `nestedScrollerCanScrollUp`, `ScrollLockBridge`

## Tests

- `web/src/components/ai-elements/conversation.test.tsx` ("keeps a reader who scrolled away from following when content shrinks within reach of the end", "lets an upward touch scroll escape the lock while a resize is pending", "still follows the end after the reader returns to it, and after an explicit jump")
