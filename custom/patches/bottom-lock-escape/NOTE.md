# bottom-lock-escape

Needs: none
Covers: 50e89ad71e50615e

Scrolled up while a reply streams, you stay where you are: content shrinking
near the end (a tool group folding) or scrolling back down part of the way no
longer snaps you back to the bottom, and dragging up with a finger escapes
the follow-the-end lock even while the transcript is resizing, as the mouse
wheel already did.

- **Turn on:** on by default.
- **Docs:** none (fix).
- **Upstream:** proposed from `fix/bottom-lock-escape`.

## Must hold

- Once the reader has scrolled away from the end, nothing re-locks the transcript to the bottom short of the physical end: not content shrinking within 70px of it, not a partial scroll back down; what the reader sees stays put.
- An upward touch drag on the transcript escapes the lock even while a resize is pending (a drag inside a nested scroller that can still scroll up does not count), and so does any upward scroll of the reader's then, such as a scrollbar drag, counted from the last position delivered or written by a script (a pin whose event is late does not hide it); scripts' own writes and a clamp to the end do not. The guard decides a millisecond on, as the library does, so a resize delivered just after the scroll does not swallow it; a drag of the app's scrollbar thumb to the end follows again.
- Scrolling back to the end by hand, also while a resize is pending, or Jump to latest, follows the end again; following clears both lock flags at once.

## Key code

- `web/src/components/ai-elements/conversation.tsx`: `guardReaderEscape`, `nestedScrollerCanScrollUp`, `ScrollLockBridge`

## Tests

- `web/src/components/ai-elements/conversation.test.tsx` ("keeps a reader who scrolled away from following when content shrinks within reach of the end", "keeps a reader who scrolled back down part of the way from following", "lets an upward touch scroll escape the lock while a resize is pending", "lets an upward scrollbar drag escape the lock while a resize is pending", "lets a scrollbar drag escape after a pin whose scroll event has not arrived", "lets a scroll up escape when the resize is delivered just after it", "follows again when the reader drags the scrollbar thumb to the end while a resize is pending", "follows again when the reader reaches the end while a resize is pending", "follows again after Jump to latest")
